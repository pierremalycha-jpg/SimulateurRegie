//go:build !windows

package main

import "os/exec"

func prepareChild(cmd *exec.Cmd)      {}
func attachChild(cmd *exec.Cmd)       {}
func processRunning(name string) bool { return false }
func openBrowser(url string)          { exec.Command("xdg-open", url).Start() }
