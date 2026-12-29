// Command solo-taskdb operates offline on an explicit Solo home directory.
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/WuErPing/solo/daemon/internal/taskdb"
)

const usage = `solo-taskdb check --home DIR
solo-taskdb backup --home DIR --file NEW_FILE
solo-taskdb restore --home DIR --file BACKUP --apply
solo-taskdb cleanup --home DIR [--apply]`

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		_, _ = fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string, out io.Writer) error {
	if len(args) == 0 {
		return errors.New(usage)
	}
	cmd := args[0]
	flags := flag.NewFlagSet(cmd, flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	home := flags.String("home", "", "offline Solo home")
	var file string
	var apply bool
	if cmd == "backup" || cmd == "restore" {
		flags.StringVar(&file, "file", "", "backup file")
	}
	if cmd == "cleanup" || cmd == "restore" {
		flags.BoolVar(&apply, "apply", false, "apply changes")
	}
	if flags.Parse(args[1:]) != nil || flags.NArg() != 0 || strings.TrimSpace(*home) == "" ||
		((cmd == "backup" || cmd == "restore") && strings.TrimSpace(file) == "") {
		return errors.New(usage)
	}
	return execute(cmd, *home, file, apply, out)
}

func execute(cmd, home, file string, apply bool, out io.Writer) error {
	switch cmd {
	case "check":
		if err := taskdb.Check(home); err != nil {
			return err
		}
		_, _ = fmt.Fprintln(out, "ok")
	case "backup":
		if err := taskdb.Backup(home, file); err != nil {
			return err
		}
		_, _ = fmt.Fprintln(out, "verified backup", file)
	case "restore":
		if !apply {
			return errors.New("restore requires --apply")
		}
		previous, err := taskdb.Restore(home, file)
		if previous != "" {
			_, _ = fmt.Fprintln(out, "previous database saved to", previous)
		}
		if err != nil {
			return err
		}
		_, _ = fmt.Fprintln(out, "restored with runnable tasks paused. Review schedules, worker outcomes, workflows and standby hosts before resuming.")
	case "cleanup":
		report, err := taskdb.Cleanup(home, apply)
		if err != nil {
			return err
		}
		label := "preview"
		if apply {
			label = "removed"
		}
		_, _ = fmt.Fprintf(out, "%s %d, skipped %d\n", label, report.Eligible, report.Skipped)
	default:
		return errors.New(usage)
	}
	return nil
}
