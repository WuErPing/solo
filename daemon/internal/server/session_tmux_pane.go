package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/WuErPing/solo/protocol"
)

// capturePaneFunc is overridable in tests to avoid real tmux invocations.
// Returns content, pane metadata, error.
var capturePaneFunc = captureTmuxPane

// formatUnixHHMM converts a Unix timestamp (seconds) to "HH:MM" in the daemon's local timezone.
func formatUnixHHMM(unixSec int64) string {
	if unixSec == 0 {
		return ""
	}
	t := time.Unix(unixSec, 0)
	return fmt.Sprintf("%02d:%02d", t.Hour(), t.Minute())
}

// formatWindowActivity converts a Unix timestamp (seconds) to a relative time string.
func formatWindowActivity(unixSec int64) string {
	if unixSec == 0 {
		return ""
	}
	diff := time.Now().Unix() - unixSec
	if diff < 60 {
		return "just now"
	}
	mins := diff / 60
	if mins < 60 {
		return fmt.Sprintf("%dm ago", mins)
	}
	hours := mins / 60
	if hours < 24 {
		return fmt.Sprintf("%dh ago", hours)
	}
	days := hours / 24
	return fmt.Sprintf("%dd ago", days)
}

// computeContentHash returns a 16-char hex SHA-256 prefix for content dedup.
func computeContentHash(content string) string {
	h := sha256.Sum256([]byte(content))
	return hex.EncodeToString(h[:8])
}

type tmuxPaneMetadata struct {
	pane         *protocol.TmuxPaneInfo
	cols         int
	historyLimit int
	historyRead  time.Time
	piPaging     bool
	cursor       *protocol.TmuxCursor
}

func captureTmuxPane(paneID string, startLine int, cols int) (string, tmuxPaneMetadata, error) {
	return captureTmuxRange(paneID, startLine, cols, 0)
}

func captureTmuxRange(paneID string, startLine, cols, end int) (string, tmuxPaneMetadata, error) {
	ctx, cancel := context.WithTimeout(context.Background(), tmuxCommandTimeout)
	defer cancel()
	// Read metadata and physical rows in the same tmux command queue. -J
	// joins soft wraps and destroys the mapping from cursor_y to screen row.
	args := []string{"display-message", "-p", "-t", paneID, gridFormat + "\n#{history_limit}\t#{pane_id}\t#{session_name}\t#{pane_index}\t#{window_name}\t#{pane_current_path}", ";", "capture-pane", "-t", paneID, "-p", "-e", "-S", strconv.Itoa(startLine)}
	if end < 0 {
		args = append(args, "-E", strconv.Itoa(end))
	}
	if cols > 0 {
		args = append(args, "-J")
	}
	out, err := exec.CommandContext(ctx, "tmux", args...).Output()
	if err != nil {
		return "", tmuxPaneMetadata{}, err
	}
	line, content, ok := strings.Cut(string(out), "\n")
	if !ok {
		return "", tmuxPaneMetadata{}, fmt.Errorf("missing tmux grid")
	}
	meta := parseGrid(line)
	identity, content, ok := strings.Cut(content, "\n")
	if !ok {
		return "", tmuxPaneMetadata{}, fmt.Errorf("missing pane metadata")
	}
	limit, identity, _ := strings.Cut(identity, "\t")
	meta.historyLimit, _ = strconv.Atoi(limit)
	fields := strings.SplitN(identity, "\t", 5)
	if len(fields) == 5 && meta.cursor != nil && fields[0] == paneID {
		index, _ := strconv.Atoi(fields[2])
		meta.pane = &protocol.TmuxPaneInfo{PaneID: paneID, PanePID: meta.cursor.PanePID, CurrentCmd: meta.cursor.Program, SessionName: fields[1], PaneIndex: index, WindowName: fields[3], WorkingDir: fields[4]}
	}
	if cols > 0 {
		content = wrapContentToCols(content, cols)
		meta.cursor = nil
	}
	return content, meta, nil
}

// Read the screen mode in the same call as the width. A pane in copy mode
// consumes its own input, so it cannot be paged as a fullscreen application.
// Pi reports itself either as pi or as node with a π-prefixed title.
// Re-evaluate this predicate inside if-shell, since the same shell PID can
// switch from Pi to another fullscreen program between capture and input.
const piProgram = "#{||:#{==:#{pane_current_command},pi},#{&&:#{==:#{pane_current_command},node},#{m:π*,#{pane_title}}}}"
const pageableScreen = "#{&&:#{&&:#{alternate_on},#{==:#{pane_in_mode},0}}," + piProgram + "}"

const gridFormat = "#{pane_width} " + pageableScreen + " #{pane_height} #{cursor_x} #{cursor_y} #{cursor_flag} #{alternate_on} #{pane_in_mode} #{pane_dead} #{synchronize-panes} #{pane_pid} #{history_size} #{pane_current_command}"

func parseGrid(line string) tmuxPaneMetadata {
	fields := strings.SplitN(line, " ", 13)
	if len(fields) < 2 {
		return tmuxPaneMetadata{}
	}
	cols, _ := strconv.Atoi(fields[0])
	meta := tmuxPaneMetadata{cols: cols, piPaging: fields[1] == "1"}
	if len(fields) != 13 || cols < 1 {
		return meta
	}
	var c protocol.TmuxCursor
	for i, v := range map[int]*int{2: &c.Rows, 3: &c.X, 4: &c.Y, 10: &c.PanePID} {
		n, err := strconv.Atoi(fields[i])
		if err != nil || n < 0 {
			return meta
		}
		*v = n
	}
	if c.Rows == 0 || c.Y >= c.Rows || c.X > cols || c.PanePID == 0 {
		return meta
	}
	c.X = min(c.X, cols-1)
	c.Visible = fields[5] == "1"
	c.Alternate = fields[6] == "1"
	c.InMode = fields[7] != "0"
	c.Blocked = fields[8] != "0" || fields[9] != "0"
	if lines, err := strconv.Atoi(fields[11]); err == nil && lines >= 0 {
		c.HistoryLines = &lines
	}
	c.Program = fields[12]
	c.CodexPaging = c.Program == "codex" && c.Alternate && !c.InMode && !c.Blocked
	c.Blocked = c.Blocked || !programName.MatchString(c.Program)
	meta.cursor = &c
	return meta
}

const tabWidth = 8

// wideRanges lists Unicode ranges approximated as double-width for terminal
// wrapping (CJK, Hangul, fullwidth forms, box drawing, common emoji). Sorted
// ascending by start codepoint and non-overlapping, so runeDisplayWidth can
// stop scanning once a rune falls below a range's start.
var wideRanges = [][2]rune{
	{0x1100, 0x115f},
	{0x2329, 0x232a},
	{0x2e80, 0xa4cf},
	{0xac00, 0xd7a3},
	{0xf900, 0xfaff},
	{0xfe30, 0xfe6f},
	{0xff00, 0xff60},
	{0xffe0, 0xffe6},
	{0x1f300, 0x1f64f},
	{0x1f900, 0x1f9ff},
}

// runeDisplayWidth returns the approximate terminal column count for a rune:
// 2 for wide characters (see wideRanges), 1 otherwise. Tab is context-dependent
// and handled by the caller, not here.
func runeDisplayWidth(r rune) int {
	for _, rng := range wideRanges {
		if r < rng[0] {
			return 1
		}
		if r <= rng[1] {
			return 2
		}
	}
	return 1
}

// scanCSISequence scans a CSI escape sequence (\x1b[...<final byte>) starting at
// line[i] and returns the full sequence plus the index just past it.
func scanCSISequence(line string, i int) (string, int) {
	end := i + 2
	for end < len(line) {
		c := line[end]
		end++
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '~' {
			break
		}
	}
	return line[i:end], end
}

// sgrState tracks the active SGR (color/style) parameters so they can be closed
// at a wrap point and reopened on the continuation line.
type sgrState struct{ params string }

// updateFromSeq folds a CSI sequence into the tracked state. Only SGR sequences
// (\x1b[...m) matter; a reset ("" or "0") clears the state, other params append.
func (s *sgrState) updateFromSeq(seq string) {
	if len(seq) < 3 || seq[len(seq)-1] != 'm' {
		return
	}
	params := seq[2 : len(seq)-1] // strip "\x1b[" and "m"
	if params == "" || params == "0" {
		s.params = ""
		return
	}
	if s.params != "" {
		s.params += ";"
	}
	s.params += params
}

func (s *sgrState) active() bool      { return s.params != "" }
func (s *sgrState) reopenSeq() string { return "\x1b[" + s.params + "m" }

// wrapContentToCols rewraps a terminal capture to a target column count.
// It is ANSI-aware: CSI SGR escape sequences are preserved and carried across
// wrapped lines so that colors/styles stay correct. Wide characters (CJK,
// box drawing) are approximated via runeDisplayWidth, which is sufficient for
// preventing xterm.js from wrapping already-wrapped ASCII box-drawing tables.
func wrapContentToCols(content string, cols int) string {
	if cols <= 0 {
		return content
	}
	lines := strings.Split(content, "\n")
	for i, line := range lines {
		lines[i] = wrapLineToCols(line, cols)
	}
	return strings.Join(lines, "\n")
}

// wrapLineToCols rewraps a single line (no embedded newlines) to cols columns,
// closing and reopening the active SGR style at each wrap point.
func wrapLineToCols(line string, cols int) string {
	if len(line) == 0 {
		return ""
	}

	var out, cur strings.Builder
	var sgr sgrState
	visible := 0

	for i := 0; i < len(line); {
		if line[i] == '\x1b' && i+1 < len(line) && line[i+1] == '[' {
			seq, end := scanCSISequence(line, i)
			sgr.updateFromSeq(seq)
			cur.WriteString(seq)
			i = end
			continue
		}

		r, size := utf8.DecodeRuneInString(line[i:])
		width := runeDisplayWidth(r)
		if r == '\t' {
			width = tabWidth - (visible % tabWidth)
		}

		if visible+width > cols && visible > 0 {
			// Wrap before this character. Close active styles on the current
			// line and reopen them on the next line.
			if sgr.active() {
				cur.WriteString("\x1b[0m")
			}
			out.WriteString(cur.String())
			out.WriteByte('\n')
			cur.Reset()
			visible = 0
			if sgr.active() {
				cur.WriteString(sgr.reopenSeq())
			}
		}

		cur.WriteRune(r)
		visible += width
		i += size
	}

	out.WriteString(cur.String())
	return out.String()
}
