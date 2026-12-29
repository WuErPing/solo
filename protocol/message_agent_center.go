package protocol

// AgentCenterRequest addresses a host-owned observation. A client cannot
// supply its own executable, working directory or provider resume handle.
// genzod
type AgentCenterRequest struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId"`
	Action    string `json:"action"`
	ID        string `json:"id,omitempty"`
}

func (*AgentCenterRequest) MsgType() string { return "agent_center_request" }

// AgentInstance is a public projection. Do not include process arguments,
// environment, terminal contents or raw provider errors.
// genzod
type AgentInstance struct {
	ID          string `json:"id"`
	Provider    string `json:"provider"`
	Source      string `json:"source"`
	Access      string `json:"access"`
	Status      string `json:"status"`
	Detail      string `json:"detail,omitempty"`
	PID         int    `json:"pid,omitempty"`
	StartedAt   string `json:"startedAt,omitempty"`
	Cwd         string `json:"cwd,omitempty"`
	Model       string `json:"model,omitempty"`
	NativeID    string `json:"nativeId,omitempty"`
	AgentID     string `json:"agentId,omitempty"`
	PaneID      string `json:"paneId,omitempty"`
	PanePID     int    `json:"panePid,omitempty"`
	SessionName string `json:"sessionName,omitempty"`
	Title       string `json:"title,omitempty"`
}

// genzod
type AgentCenterResponsePayload struct {
	RequestID string          `json:"requestId"`
	Entries   []AgentInstance `json:"entries"`
	AgentID   string          `json:"agentId,omitempty"`
	Warning   string          `json:"warning,omitempty"`
	Error     string          `json:"error,omitempty"`
}

// genzod
type AgentCenterResponse struct {
	Type    string                     `json:"type"`
	Payload AgentCenterResponsePayload `json:"payload"`
}

func (*AgentCenterResponse) MsgType() string { return "agent_center_response" }
