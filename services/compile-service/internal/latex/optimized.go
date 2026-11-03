package latex

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const fastDir = BuildDir + "/fast"
const fastVersion = "pdflatex-fast-v1"
const maxFastPasses = 8

var simpleMain = regexp.MustCompile(`^[a-zA-Z0-9_./-]+\.tex$`)
var explicitDocument = regexp.MustCompile(`(?m)^[\t ]*\\begin\{document\}`)
var rerunRequired = regexp.MustCompile(`(?i)Label\(s\) may have changed|Rerun to get|Please \(re\)run Biber|rerunfilecheck Warning: File .* has changed`)
var extraTools = regexp.MustCompile(`(?i)\\(?:makeindex|makeglossaries|makenomenclature|bibliography\s*\{|bibliographystyle|tikzexternalize)\b|\{(?:[^{}]*,)?\s*(?:glossaries(?:-extra)?|imakeidx|makeidx|nomencl|minted|pythontex|sagetex|asymptote)\s*(?:,[^{}]*)?\}`)

type fastState struct {
	Fingerprint      string `json:"fingerprint"`
	PDFHash          string `json:"pdfHash"`
	Success          bool   `json:"success"`
	BibliographyHash string `json:"bibliographyHash,omitempty"`
}

type sourceRestoreError struct{ err error }

func (e *sourceRestoreError) Error() string {
	return "restoring original compiler input: " + e.err.Error()
}
func (e *sourceRestoreError) Unwrap() error { return e.err }

// OptimizedEnabled is opt-in outside the local Compose profile.
func OptimizedEnabled() bool {
	return strings.EqualFold(os.Getenv("COMPILE_FAST_PDFLATEX"), "true")
}

// Warmup pays the packaged Biber extraction cost before queue consumers start.
func Warmup(ctx context.Context) error {
	if !OptimizedEnabled() {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	return runCommand(ctx, os.TempDir(), "biber", "--version")
}

func runOptimized(ctx context.Context, dir, mainPath string, execute executor) (result Result, err error) {
	result.Pipeline = "pdflatex-fast"
	job := strings.TrimSuffix(filepath.Base(mainPath), filepath.Ext(mainPath))
	result.PDFPath = filepath.Join(dir, fastDir, job+".pdf")
	if !simpleMain.MatchString(filepath.ToSlash(mainPath)) {
		return result, errors.New("main path requires latexmk quoting")
	}
	mainFile, joinErr := SafeJoin(dir, mainPath)
	if joinErr != nil {
		return result, joinErr
	}
	original, readErr := os.ReadFile(mainFile)
	if readErr != nil {
		return result, readErr
	}
	if !explicitDocument.Match(withoutComments(original)) {
		return result, errors.New("no explicit document boundary")
	}
	fingerprint, sourceErr := inputFingerprint(ctx, dir, mainPath)
	if sourceErr != nil {
		return result, sourceErr
	}
	statePath := filepath.Join(dir, BuildDir, "fast-state.json")
	var state fastState
	if raw, e := os.ReadFile(statePath); e == nil {
		_ = json.Unmarshal(raw, &state)
	}
	if state.Fingerprint == fingerprint && !state.Success {
		return result, errors.New("previous optimized attempt for these inputs requires latexmk")
	}
	previousSuccess := state.Success
	if state.Success && state.Fingerprint == fingerprint {
		if digest, e := hashFile(result.PDFPath); e == nil && digest == state.PDFHash {
			result.Pipeline = "pdflatex-fast-cache"
			result.FormatCached = true
			result.Log = readFastLog(dir, job)
			return result, nil
		}
	}
	defer func() {
		result.Log = readFastLog(dir, job)
		if err != nil && ctx.Err() == nil {
			// A partial optimized build never contaminates the regular latexmk cache.
			_ = os.RemoveAll(filepath.Join(dir, fastDir))
			_ = writeState(statePath, fastState{Fingerprint: fingerprint})
		}
	}()
	if !previousSuccess {
		if e := os.RemoveAll(filepath.Join(dir, fastDir)); e != nil {
			return result, e
		}
	}
	if e := mirrorSourceDirs(dir); e != nil {
		return result, e
	}
	fmtPath := filepath.Join(dir, fastDir, job+".fmt")
	formatExists := false
	if _, e := os.Stat(fmtPath); e == nil {
		formatExists = true
	}
	if !formatExists || state.Fingerprint != fingerprint {
		if e := buildFormat(ctx, dir, mainPath, job, original, execute); e != nil {
			return result, e
		}
	} else {
		result.FormatCached = true
	}
	bcfPath := filepath.Join(dir, fastDir, job+".bcf")
	bcfBuilt := ""
	if previousSuccess {
		if _, e := os.Stat(filepath.Join(dir, fastDir, job+".bbl")); e == nil {
			bcfBuilt = state.BibliographyHash
		}
	}
	readyForPDF := previousSuccess
	for pass := 1; pass <= maxFastPasses; pass++ {
		if e := ctx.Err(); e != nil {
			return result, e
		}
		before, e := auxiliaryFingerprint(filepath.Join(dir, fastDir))
		if e != nil {
			return result, e
		}
		final := readyForPDF || pass >= 3
		args := []string{"-interaction=nonstopmode", "-halt-on-error", "-file-line-error", "-recorder", "-output-directory=" + fastDir,
			"-cnf-line=TEXFORMATS=./" + fastDir, "-fmt=" + job, "-jobname=" + job}
		if !final {
			args = append(args, "-draftmode")
		}
		args = append(args, filepath.ToSlash(mainPath))
		result.TexPasses++
		if e := execute(ctx, dir, "pdflatex", args...); e != nil {
			return result, fmt.Errorf("optimized TeX pass: %w", e)
		}
		if e := checkExtraOutputs(filepath.Join(dir, fastDir)); e != nil {
			return result, e
		}
		bcf, bcfErr := bibliographyFingerprint(dir, bcfPath)
		if bcfErr != nil && !errors.Is(bcfErr, fs.ErrNotExist) {
			return result, bcfErr
		}
		if bcfErr == nil && bcf != bcfBuilt {
			if e := execute(ctx, dir, "biber", filepath.ToSlash(filepath.Join(fastDir, job))); e != nil {
				return result, fmt.Errorf("optimized bibliography: %w", e)
			}
			result.BiberRuns++
			bcfBuilt = bcf
			continue
		}
		after, e := auxiliaryFingerprint(filepath.Join(dir, fastDir))
		if e != nil {
			return result, e
		}
		if final && before == after && !rerunRequired.MatchString(readFastLog(dir, job)) {
			data, e := os.ReadFile(result.PDFPath)
			if e != nil || !bytes.HasPrefix(data, []byte("%PDF-")) {
				return result, errors.New("optimized run produced no PDF")
			}
			pdfHash := sha256.Sum256(data)
			if e := writeState(statePath, fastState{Fingerprint: fingerprint, PDFHash: hex.EncodeToString(pdfHash[:]), Success: true, BibliographyHash: bcfBuilt}); e != nil {
				return result, e
			}
			return result, nil
		}
		// Plain documents can finish on the second pass; the final pass must still
		// prove that auxiliary state did not change before its PDF is accepted.
		if !rerunRequired.MatchString(readFastLog(dir, job)) {
			readyForPDF = true
		}
	}
	return result, errors.New("optimized auxiliary files did not converge")
}

func buildFormat(ctx context.Context, dir, mainPath, job string, original []byte, execute executor) (err error) {
	path := filepath.Join(dir, filepath.FromSlash(mainPath))
	// This is the worker's disposable source copy, never the project-service source.
	// Keeping its filename and line count preserves jobname/path-dependent macros.
	if e := os.WriteFile(path, append([]byte(`\pdfcompresslevel=1 `), original...), 0o644); e != nil {
		return e
	}
	defer func() {
		if e := os.WriteFile(path, original, 0o644); e != nil {
			err = &sourceRestoreError{e}
		}
	}()
	fmtCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if e := execute(fmtCtx, dir, "pdftex", "-ini", "-interaction=nonstopmode", "-halt-on-error", "-recorder", "-jobname="+job,
		"-output-directory="+fastDir, "&pdflatex", "mylatexformat.ltx", filepath.ToSlash(mainPath)); e != nil {
		return fmt.Errorf("format preparation: %w", e)
	}
	if _, e := os.Stat(filepath.Join(dir, fastDir, job+".fmt")); e != nil {
		return fmt.Errorf("format unavailable: %w", e)
	}
	return nil
}

func inputFingerprint(ctx context.Context, dir, mainPath string) (string, error) {
	h := sha256.New()
	version := os.Getenv("COMPILE_TEX_CACHE_VERSION")
	if version == "" {
		version = processCacheVersion
	}
	fmt.Fprintf(h, "%s\x00%s\x00%s\x00", fastVersion, version, filepath.ToSlash(mainPath))
	err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		rel, _ := filepath.Rel(dir, path)
		if rel == BuildDir {
			return filepath.SkipDir
		}
		if entry.Type()&os.ModeSymlink != 0 {
			return errors.New("symlink input requires latexmk")
		}
		if entry.IsDir() {
			return nil
		}
		if entry.Name() == ".latexmkrc" || entry.Name() == "latexmkrc" {
			return errors.New("custom latexmk configuration")
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		ext := strings.ToLower(filepath.Ext(path))
		if (ext == ".tex" || ext == ".sty" || ext == ".cls") && extraTools.Match(withoutComments(data)) {
			return errors.New("document requests additional build tools")
		}
		fmt.Fprintf(h, "%s\x00%d\x00", filepath.ToSlash(rel), len(data))
		_, _ = h.Write(data)
		return nil
	})
	if err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

var processCacheVersion = fmt.Sprintf("process-%d", time.Now().UnixNano())

func auxiliaryFingerprint(dir string) (string, error) {
	h := sha256.New()
	err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		if entry.Type()&os.ModeSymlink != 0 {
			return errors.New("symlink compiler output")
		}
		name := entry.Name()
		for _, suffix := range []string{".pdf", ".fmt", ".log", ".blg", ".fls", ".run.xml", ".synctex.gz"} {
			if strings.HasSuffix(name, suffix) {
				return nil
			}
		}
		rel, _ := filepath.Rel(dir, path)
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		fmt.Fprintf(h, "%s\x00%d\x00", rel, len(data))
		_, _ = h.Write(data)
		return nil
	})
	if err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func checkExtraOutputs(dir string) error {
	return filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		switch filepath.Ext(path) {
		case ".idx", ".glo", ".acn", ".nlo", ".slo":
			return errors.New("index/glossary output requires latexmk")
		case ".aux":
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			if bytes.Contains(data, []byte(`\bibdata`)) || bytes.Contains(data, []byte(`\bibstyle`)) {
				return errors.New("BibTeX bibliography requires latexmk")
			}
		}
		return nil
	})
}

func mirrorSourceDirs(dir string) error {
	return filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(dir, path)
		if rel == BuildDir {
			return filepath.SkipDir
		}
		if entry.IsDir() {
			return os.MkdirAll(filepath.Join(dir, fastDir, rel), 0o755)
		}
		return nil
	})
}

func hashFile(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// BCF alone does not change when a cited .bib entry is edited. Hash the actual
// local data sources as well, including glob matches and local Biber settings.
func bibliographyFingerprint(dir, path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	_, _ = h.Write(data)
	decoder := xml.NewDecoder(bytes.NewReader(data))
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", fmt.Errorf("bibliography control file: %w", err)
		}
		start, ok := token.(xml.StartElement)
		if !ok || start.Name.Local != "datasource" {
			continue
		}
		var source string
		if err := decoder.DecodeElement(&source, &start); err != nil {
			return "", err
		}
		source = strings.TrimSpace(source)
		if strings.Contains(source, "://") {
			return "", errors.New("remote bibliography requires latexmk")
		}
		local, err := SafeJoin(dir, source)
		if err != nil {
			return "", err
		}
		matches, err := filepath.Glob(local)
		if err != nil || len(matches) == 0 {
			return "", fmt.Errorf("bibliography data source unavailable: %s", source)
		}
		for _, match := range matches {
			digest, err := hashFile(match)
			if err != nil {
				return "", err
			}
			fmt.Fprintf(h, "%s\x00%s\x00", match, digest)
		}
	}
	for _, name := range []string{"biber.conf", ".biber.conf"} {
		if data, err := os.ReadFile(filepath.Join(dir, name)); err == nil {
			_, _ = h.Write(data)
		} else if !errors.Is(err, fs.ErrNotExist) {
			return "", err
		}
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func readFastLog(dir, job string) string {
	data, _ := os.ReadFile(filepath.Join(dir, fastDir, job+".log"))
	return normalizeLog(string(data))
}

func writeState(path string, state fastState) error {
	data, err := json.Marshal(state)
	if err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o600)
}

func withoutComments(source []byte) []byte {
	out := append([]byte(nil), source...)
	comment := false
	for i, value := range source {
		if value == '\n' {
			comment = false
			continue
		}
		if value == '%' && !comment {
			slashes := 0
			for j := i - 1; j >= 0 && source[j] == '\\'; j-- {
				slashes++
			}
			comment = slashes%2 == 0
		}
		if comment {
			out[i] = ' '
		}
	}
	return out
}
