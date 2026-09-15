//go:build !unix

package latex

import "os/exec"

// isolateProcessGroup is a no-op outside Unix; the worker only runs in Linux
// containers, and this file lets the package build and test on other systems.
func isolateProcessGroup(cmd *exec.Cmd) {}
