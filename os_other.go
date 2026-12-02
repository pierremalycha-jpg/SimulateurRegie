//go:build !windows

package main

import (
	"os"
	"os/exec"
	"strconv"
	"strings"
)

func prepareChild(cmd *exec.Cmd)      {}
func attachChild(cmd *exec.Cmd)       {}
func processRunning(name string) bool { return false }
func openBrowser(url string)          { exec.Command("xdg-open", url).Start() }

// cpuTimes : temps processeur cumulés (inactif, total), lus dans /proc/stat (essais sous Linux).
func cpuTimes() (idle, total uint64, ok bool) {
	b, err := os.ReadFile("/proc/stat")
	if err != nil {
		return 0, 0, false
	}
	f := strings.Fields(strings.SplitN(string(b), "\n", 2)[0])
	if len(f) < 5 || f[0] != "cpu" {
		return 0, 0, false
	}
	for i, s := range f[1:] {
		v, _ := strconv.ParseUint(s, 10, 64)
		total += v
		if i == 3 || i == 4 { // idle, iowait
			idle += v
		}
	}
	return idle, total, true
}
