package protocol

// genzod
// IdeaPlan uses wall-clock times in Zone. End limits admission, not completion.
type IdeaPlan struct {
	Priority        int      `json:"priority,omitempty"`
	DependsOn       []string `json:"dependsOn,omitempty"`
	CatchUp         *bool    `json:"catchUp,omitempty"`
	KeepRunning     *bool    `json:"keepRunning,omitempty"`
	AgentSession    bool     `json:"agentSession,omitempty"`
	Cron            string   `json:"cron,omitempty"`
	IntervalMinutes int      `json:"intervalMinutes,omitempty"`
	Check           string   `json:"check,omitempty"`
	VerifyPrompt    string   `json:"verifyPrompt,omitempty"`
	Attempts        int      `json:"attempts,omitempty"`
	TimeoutMinutes  int      `json:"timeoutMinutes,omitempty"`
	Model           string   `json:"model,omitempty"`
	ModeID          string   `json:"modeId,omitempty"`
	Thinking        string   `json:"thinking,omitempty"`
	Cwd             string   `json:"cwd"`
	Provider        string   `json:"provider"`
	Reserve         int      `json:"reserve"`
	Zone            string   `json:"zone"`
	Date            string   `json:"date"`
	Start           string   `json:"start"`
	End             string   `json:"end"`
	Repeat          string   `json:"repeat"`
}

// genzod
type IdeaTask struct {
	WorkerID string   `json:"workerId,omitempty"`
	Plan     IdeaPlan `json:"plan"`
	Status   string   `json:"status"`
	NextAt   string   `json:"nextAt,omitempty"`
	CheckAt  string   `json:"checkAt,omitempty"`
	Reason   string   `json:"reason,omitempty"`
}

// genzod
type TaskAttempt struct {
	StartedAt  string `json:"startedAt"`
	FinishedAt string `json:"finishedAt,omitempty"`
	Status     string `json:"status"`
	Summary    string `json:"summary,omitempty"`
	Feedback   string `json:"feedback,omitempty"`
}

// genzod
type IdeaRun struct {
	ID           string        `json:"id,omitempty"`
	Activity     *TaskActivity `json:"activity,omitempty"`
	AgentID      string        `json:"agentId,omitempty"`
	Attempts     []TaskAttempt `json:"attempts,omitempty"`
	ScheduledAt  string        `json:"scheduledAt"`
	StartedAt    string        `json:"startedAt"`
	FinishedAt   string        `json:"finishedAt,omitempty"`
	Provider     string        `json:"provider"`
	Status       string        `json:"status"`
	Cwd          string        `json:"cwd,omitempty"`
	Instructions string        `json:"instructions,omitempty"`
	Description  string        `json:"description,omitempty"`
	Summary      string        `json:"summary,omitempty"`
	Output       string        `json:"output,omitempty"`
	Error        string        `json:"error,omitempty"`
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
	Source    string    `json:"source,omitempty"`
	Before    int       `json:"before,omitempty"`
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
type TaskSummary struct {
	Activity   *TaskActivity `json:"activity,omitempty"`
	ID         string        `json:"id"`
	Source     string        `json:"source"`
	Title      string        `json:"title"`
	Status     string        `json:"status"`
	Provider   string        `json:"provider"`
	Cwd        string        `json:"cwd"`
	NextAt     string        `json:"nextAt,omitempty"`
	LastAt     string        `json:"lastAt,omitempty"`
	LastStatus string        `json:"lastStatus,omitempty"`
	Detail     string        `json:"detail,omitempty"`
	Summary    string        `json:"summary,omitempty"`
}

// genzod
type IdeasResponsePayload struct {
	History   []TaskHistoryEntry `json:"history,omitempty"`
	Tasks     []TaskSummary      `json:"tasks,omitempty"`
	RequestID string             `json:"requestId"`
	Ideas     []Idea             `json:"ideas"`
	Error     *string            `json:"error"`
}

// genzod
type IdeasResponse struct {
	Type    string               `json:"type"`
	Payload IdeasResponsePayload `json:"payload"`
}

func (m IdeasResponse) MsgType() string { return "ideas/response" }

// genzod
type TaskEvent struct {
	Phase string `json:"phase"`
	At    string `json:"at"`
}

// genzod
type TaskActivity struct {
	Phase       string      `json:"phase"`
	HeartbeatAt string      `json:"heartbeatAt"`
	ProgressAt  string      `json:"progressAt"`
	ProviderAt  string      `json:"providerAt,omitempty"`
	Warning     string      `json:"warning,omitempty"`
	Recoveries  int         `json:"recoveries"`
	Events      []TaskEvent `json:"events,omitempty"`
}

// genzod
type TaskHistoryEntry struct {
	Seq        int           `json:"seq"`
	ID         string        `json:"id"`
	Source     string        `json:"source"`
	TaskID     string        `json:"taskId"`
	Status     string        `json:"status"`
	StartedAt  string        `json:"startedAt"`
	FinishedAt string        `json:"finishedAt"`
	Summary    string        `json:"summary"`
	Activity   *TaskActivity `json:"activity,omitempty"`
}
