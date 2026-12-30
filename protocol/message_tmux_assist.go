package protocol

// genzod
type TmuxAssistTarget struct {
	PaneID      string `json:"paneId"`
	PanePID     int    `json:"panePid"`
	SessionName string `json:"sessionName"`
}

// genzod
type TmuxAssistRequest struct {
	Type      string           `json:"type"`
	RequestID string           `json:"requestId"`
	Target    TmuxAssistTarget `json:"target"`
	Op        string           `json:"op"`
	RunID     string           `json:"runId,omitempty"`
	Revision  int              `json:"revision,omitempty"`
	Message   string           `json:"message,omitempty"`
	Mode      string           `json:"mode,omitempty"`
	Model     string           `json:"model,omitempty"`
	Lines     int              `json:"lines,omitempty"`
	MaxSteps  int              `json:"maxSteps,omitempty"`
}

func (TmuxAssistRequest) MsgType() string { return "tmux/assist" }

// genzod
type TmuxAssistAction struct {
	Kind          string `json:"kind"`
	Value         string `json:"value,omitempty"`
	Pane          string `json:"pane,omitempty"`
	OnFailure     bool   `json:"onFailure,omitempty"`
	IncludeOutput bool   `json:"includeOutput,omitempty"`
}

// genzod
type TmuxAssistJob struct {
	ID          string             `json:"id"`
	Revision    int                `json:"revision"`
	Status      string             `json:"status"`
	Detail      string             `json:"detail"`
	Index       int                `json:"index"`
	Actions     []TmuxAssistAction `json:"actions,omitempty"`
	Destination *TmuxAssistTarget  `json:"destination,omitempty"`
	Program     string             `json:"program,omitempty"`
	Model       string             `json:"model,omitempty"`
}

// genzod
type TmuxAssistModel struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Role  string `json:"role,omitempty"`
}

// genzod
type TmuxAssistPayload struct {
	RequestID string            `json:"requestId"`
	Error     string            `json:"error,omitempty"`
	Job       TmuxAssistJob     `json:"job"`
	History   []string          `json:"history,omitempty"`
	Models    []TmuxAssistModel `json:"models,omitempty"`
}

// genzod
type TmuxAssistResponse struct {
	Type    string            `json:"type"`
	Payload TmuxAssistPayload `json:"payload"`
}

func (TmuxAssistResponse) MsgType() string { return "tmux/assist/response" }
