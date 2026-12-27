package protocol

// genzod
// IdeaPlan uses wall-clock times in Zone. End limits admission, not completion.
type IdeaPlan struct {
	Cwd      string `json:"cwd"`
	Provider string `json:"provider"`
	Reserve  int    `json:"reserve"`
	Zone     string `json:"zone"`
	Date     string `json:"date"`
	Start    string `json:"start"`
	End      string `json:"end"`
	Repeat   string `json:"repeat"`
}

// genzod
type IdeaTask struct {
	Plan    IdeaPlan `json:"plan"`
	Status  string   `json:"status"`
	NextAt  string   `json:"nextAt,omitempty"`
	CheckAt string   `json:"checkAt,omitempty"`
	Reason  string   `json:"reason,omitempty"`
}

// genzod
type IdeaRun struct {
	ScheduledAt  string `json:"scheduledAt"`
	StartedAt    string `json:"startedAt"`
	FinishedAt   string `json:"finishedAt,omitempty"`
	Provider     string `json:"provider"`
	Status       string `json:"status"`
	Cwd          string `json:"cwd,omitempty"`
	Instructions string `json:"instructions,omitempty"`
	Description  string `json:"description,omitempty"`
	Summary      string `json:"summary,omitempty"`
	Output       string `json:"output,omitempty"`
	Error        string `json:"error,omitempty"`
}

// genzod
type Idea struct {
	ID        string    `json:"id"`
	Version   int       `json:"version"`
	Title     string    `json:"title"`
	Prompt    string    `json:"prompt"`
	CreatedAt string    `json:"createdAt"`
	UpdatedAt string    `json:"updatedAt"`
	Task      *IdeaTask `json:"task,omitempty"`
	Runs      []IdeaRun `json:"runs"`
}

// genzod
type IdeasRequest struct {
	Type      string    `json:"type"`
	RequestID string    `json:"requestId"`
	Action    string    `json:"action"`
	ID        string    `json:"id,omitempty"`
	Version   int       `json:"version,omitempty"`
	Title     string    `json:"title,omitempty"`
	Prompt    string    `json:"prompt,omitempty"`
	Plan      *IdeaPlan `json:"plan,omitempty"`
}

func (m IdeasRequest) MsgType() string { return "ideas/request" }

// genzod
type IdeasResponsePayload struct {
	RequestID string  `json:"requestId"`
	Ideas     []Idea  `json:"ideas"`
	Error     *string `json:"error"`
}

// genzod
type IdeasResponse struct {
	Type    string               `json:"type"`
	Payload IdeasResponsePayload `json:"payload"`
}

func (m IdeasResponse) MsgType() string { return "ideas/response" }
