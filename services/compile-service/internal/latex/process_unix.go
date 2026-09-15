//go:build unix

package latex

import (
	"os/exec"
	"syscall"
	"time"
)

// isolateProcessGroup puts latexmk and the engines it starts in their own group,
// so a timeout kills all of them instead of leaving pdflatex running.
func isolateProcessGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	cmd.WaitDelay = 5 * time.Second
}
