package server

import (
	"strconv"
	"strings"

	"golang.org/x/sync/singleflight"

	"github.com/WuErPing/solo/protocol"
)

// capturePaneFlight coalesces concurrent capture-pane requests for the same pane+startLine.
var capturePaneFlight singleflight.Group

func (s *Session) handleTmuxListAgents(m *protocol.TmuxListAgentsRequest) {
	if s.tmuxWatcher != nil {
		s.tmuxWatcher.watch(false)
	}
	agentNames := s.cfg.GetTmuxAgentNames()
	agents, otherPanes, hashes, err := s.tmuxScans.list(agentNames)
	if err != nil {
		errMsg := err.Error()
		s.logger.Error("tmux list agents failed", "error", errMsg)
		// Saved launch commands remain useful after the last tmux session closes.
		s.sendTmuxListAgentsResponse(m.RequestID, nil, nil, s.tmuxCommandHistory(nil), nil, &errMsg)
		return
	}

	s.logger.Debug("tmux scan result",
		"agents", len(agents),
		"otherPanes", len(otherPanes),
		"agentNames", agentNames,
	)
	for _, a := range agents {
		s.logger.Debug("tmux detected agent",
			"paneID", a.PaneID,
			"agentName", a.AgentName,
			"currentCmd", a.CurrentCmd,
			"launchCmd", a.LaunchCmd,
			"status", a.Status,
		)
	}
	for _, p := range otherPanes {
		s.logger.Debug("tmux other pane",
			"paneID", p.PaneID,
			"currentCmd", p.CurrentCmd,
			"title", p.Title,
		)
	}

	// Detect agent activity by comparing pane content hashes between scans.
	s.detectAgentActivity(agents, hashes)

	// Filter tmux window_activity noise for non-agent panes.
	s.filterWindowActivity(otherPanes)

	// Drop activity state for panes that vanished (e.g. killed sessions).
	s.prunePaneActivityState(agents, otherPanes)

	history := s.tmuxCommandHistory(agents)
	var inputHistory []protocol.TmuxInputEntry
	if s.cfg.SoloHome != "" {
		_, inputStore := s.tmuxHistory()
		for _, e := range inputStore.Entries() {
			inputHistory = append(inputHistory, protocol.TmuxInputEntry{
				Text:     e.Text,
				Count:    e.Count,
				LastUsed: e.LastUsed,
			})
		}
	}
	s.sendTmuxListAgentsResponse(m.RequestID, agents, otherPanes, history, inputHistory, nil)
}

func (s *Session) tmuxCommandHistory(agents []protocol.TmuxAgentInfo) []protocol.AgentCommandEntry {
	if s.cfg.SoloHome == "" {
		return nil
	}
	var history []protocol.AgentCommandEntry
	store, _ := s.tmuxHistory()
	var newEntries []AgentCommandEntry
	for _, a := range agents {
		if a.LaunchCmd != "" {
			newEntries = append(newEntries, AgentCommandEntry{
				AgentName: a.AgentName,
				LaunchCmd: a.LaunchCmd,
			})
		} else {
			s.logger.Debug("tmux agent skipped due to empty launchCmd", "paneID", a.PaneID, "agentName", a.AgentName)
		}
	}
	store.refresh(newEntries)
	for _, e := range store.Entries() {
		history = append(history, protocol.AgentCommandEntry{
			AgentName: e.AgentName,
			LaunchCmd: e.LaunchCmd,
			LastSeen:  e.LastSeen,
		})
	}
	return history
}

func (s *Session) sendTmuxListAgentsResponse(requestID string, agents []protocol.TmuxAgentInfo, otherPanes []protocol.TmuxPaneInfo, history []protocol.AgentCommandEntry, inputHistory []protocol.TmuxInputEntry, errMsg *string) {
	s.sendMessage(protocol.NewSessionMessage(&protocol.TmuxListAgentsResponse{
		Type: "tmux/list_agents/response",
		Payload: protocol.TmuxListAgentsResponsePayload{
			RequestID:      requestID,
			Agents:         agents,
			OtherPanes:     otherPanes,
			CommandHistory: history,
			InputHistory:   inputHistory,
			Error:          errMsg,
		},
	}))
}

func (s *Session) handleTmuxCapturePane(m *protocol.TmuxCapturePaneRequest) {
	if s.tmuxWatcher != nil {
		s.tmuxWatcher.watch(true)
	}
	startLine := -200
	if m.StartLine != nil {
		startLine = *m.StartLine
	}

	cols := 0
	if m.Cols != nil {
		cols = *m.Cols
	}

	// Coalesce concurrent requests for the same pane+startLine+cols into a single tmux call.
	key := m.PaneID + ":" + strconv.Itoa(startLine) + ":" + strconv.Itoa(cols)
	type captureResult struct {
		content string
		meta    tmuxPaneMetadata
	}
	result, err, _ := capturePaneFlight.Do(key, func() (any, error) {
		content, meta, err := capturePaneFunc(m.PaneID, startLine, cols)
		if err != nil {
			return nil, err
		}
		return captureResult{content: content, meta: meta}, nil
	})
	if err != nil {
		errMsg := err.Error()
		s.sendTmuxCaptureError(m.RequestID, errMsg)
		return
	}
	cr := result.(captureResult)
	hash := computeContentHash(cr.content)
	changed := m.LastContentHash == nil || *m.LastContentHash != hash
	payload := protocol.TmuxCapturePaneResponsePayload{RequestID: m.RequestID, ContentHash: &hash, Changed: &changed, PaneCols: &cr.meta.cols, Cursor: cr.meta.cursor, PiPaging: cr.meta.piPaging}
	if m.PanePID != 0 || m.SessionName != "" {
		pane := cr.meta.pane
		if pane == nil || pane.PaneID != m.PaneID || pane.PanePID != m.PanePID || pane.SessionName != m.SessionName {
			msg := "Pane changed or closed. Choose a pane to continue."
			s.sendTmuxCaptureError(m.RequestID, msg)
			return
		}
		payload.Pane = pane
		payload.Delta = s.previousPane.update(pane, cr.meta.cols, m.LastContentHash, hash, cr.content)
	}
	if changed && payload.Delta == nil {
		payload.Content = cr.content
	}
	s.sendMessage(protocol.NewSessionMessage(&protocol.TmuxCapturePaneResponse{Type: "tmux/capture_pane/response", Payload: payload}))
}

func (s *Session) sendTmuxCaptureError(requestID, message string) {
	s.sendMessage(protocol.NewSessionMessage(&protocol.TmuxCapturePaneResponse{
		Type:    "tmux/capture_pane/response",
		Payload: protocol.TmuxCapturePaneResponsePayload{RequestID: requestID, Error: &message},
	}))
}

func (s *Session) handleTmuxSendInput(m *protocol.TmuxSendInputRequest) {
	s.finishPaneInput(m.RequestID, m.Keys, m.SendEnter && m.Mode != "paste", s.dispatchTmuxInput(m))
}

func (s *Session) dispatchTmuxInput(m *protocol.TmuxSendInputRequest) error {
	if isPagingKey(m) {
		return s.tmuxAssist.PageIfIdle(m.PaneID, func() error { return sendPaneInput(m) })
	}
	s.tmuxAssist.TakeOver(m.PaneID)
	return sendPaneInput(m)
}

func (s *Session) handleTmuxSendKeys(m *protocol.TmuxSendKeysRequest) {
	s.tmuxAssist.TakeOver(m.PaneID)
	sendEnter := m.SendEnter == nil || *m.SendEnter
	s.finishPaneInput(m.RequestID, m.Keys, sendEnter, sendKeysToTmuxPane(m.PaneID, m.Keys, sendEnter))
}

func (s *Session) finishPaneInput(requestID, keys string, sendEnter bool, err error) {
	if err != nil {
		errMsg := err.Error()
		s.sendTmuxSendKeysResponse(requestID, &errMsg)
		return
	}
	// Record submitted text inputs (sendEnter=true) for frequency ranking.
	// Pure key presses (arrows, Esc, ^C, ...) arrive with sendEnter=false and
	// are excluded.
	if sendEnter && s.cfg.SoloHome != "" {
		if text := strings.TrimSpace(keys); text != "" {
			_, inputs := s.tmuxHistory()
			inputs.Record(text)
		}
	}
	s.sendTmuxSendKeysResponse(requestID, nil)
}

func (s *Session) sendTmuxSendKeysResponse(requestID string, errMsg *string) {
	s.sendMessage(protocol.NewSessionMessage(&protocol.TmuxSendKeysResponse{
		Type: "tmux/send_keys/response",
		Payload: protocol.TmuxSendKeysResponsePayload{
			RequestID: requestID,
			Error:     errMsg,
		},
	}))
}

func (s *Session) handleTmuxNewSession(m *protocol.TmuxNewSessionRequest) {
	err := createTmuxSession(m.Name, m.WorkingDir, m.Command)
	if err != nil {
		errMsg := err.Error()
		s.sendTmuxNewSessionResponse(m.RequestID, "", &errMsg)
		return
	}
	s.tmuxScans.invalidate()
	s.sendTmuxNewSessionResponse(m.RequestID, m.Name, nil)
}

func (s *Session) sendTmuxNewSessionResponse(requestID, sessionName string, errMsg *string) {
	s.sendMessage(protocol.NewSessionMessage(&protocol.TmuxNewSessionResponse{
		Type: "tmux/new_session/response",
		Payload: protocol.TmuxNewSessionResponsePayload{
			RequestID:   requestID,
			SessionName: sessionName,
			Error:       errMsg,
		},
	}))
}

func (s *Session) handleTmuxKillSession(m *protocol.TmuxKillSessionRequest) {
	err := killTmuxSession(m.SessionName)
	if err != nil {
		errMsg := err.Error()
		s.sendTmuxKillSessionResponse(m.RequestID, &errMsg)
		return
	}
	s.tmuxScans.invalidate()
	s.sendTmuxKillSessionResponse(m.RequestID, nil)
}

func (s *Session) sendTmuxKillSessionResponse(requestID string, errMsg *string) {
	s.sendMessage(protocol.NewSessionMessage(&protocol.TmuxKillSessionResponse{
		Type: "tmux/kill_session/response",
		Payload: protocol.TmuxKillSessionResponsePayload{
			RequestID: requestID,
			Error:     errMsg,
		},
	}))
}

func (s *Session) handleTmuxDeleteCommandHistory(m *protocol.TmuxDeleteCommandHistoryRequest) {
	if s.cfg.SoloHome == "" {
		errMsg := "SoloHome not configured"
		s.sendTmuxDeleteCommandHistoryResponse(m.RequestID, &errMsg)
		return
	}
	store, _ := s.tmuxHistory()
	store.Delete(m.LaunchCmd)
	s.sendTmuxDeleteCommandHistoryResponse(m.RequestID, nil)
}

func (s *Session) sendTmuxDeleteCommandHistoryResponse(requestID string, errMsg *string) {
	s.sendMessage(protocol.NewSessionMessage(&protocol.TmuxDeleteCommandHistoryResponse{
		Type: "tmux/delete_command_history/response",
		Payload: protocol.TmuxDeleteCommandHistoryResponsePayload{
			RequestID: requestID,
			Error:     errMsg,
		},
	}))
}

func (s *Session) handleTmuxStatusLine(m *protocol.TmuxStatusLineRequest) {
	if len(m.Sessions) > 0 {
		right, err := batchStatusRight(m.Sessions)
		if err != nil {
			msg := err.Error()
			s.sendTmuxStatusLineResponse(m.RequestID, "", "", "", &msg)
			return
		}
		s.sendMessage(protocol.NewSessionMessage(&protocol.TmuxStatusLineResponse{Type: "tmux/status_line/response", Payload: protocol.TmuxStatusLineResponsePayload{RequestID: m.RequestID, RightBySession: right}}))
		return
	}
	left, center, right, err := extractTmuxStatusLine(m.SessionID)
	if err != nil {
		errMsg := err.Error()
		s.sendTmuxStatusLineResponse(m.RequestID, "", "", "", &errMsg)
		return
	}
	s.sendTmuxStatusLineResponse(m.RequestID, left, center, right, nil)
}

func (s *Session) sendTmuxStatusLineResponse(requestID, statusLeft, statusCenter, statusRight string, errMsg *string) {
	s.sendMessage(protocol.NewSessionMessage(&protocol.TmuxStatusLineResponse{
		Type: "tmux/status_line/response",
		Payload: protocol.TmuxStatusLineResponsePayload{
			RequestID:    requestID,
			StatusLeft:   statusLeft,
			StatusCenter: statusCenter,
			StatusRight:  statusRight,
			Error:        errMsg,
		},
	}))
}
