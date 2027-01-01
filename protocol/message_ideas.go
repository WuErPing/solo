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
	Manual *ManualStart `json:"manual,omitempty"`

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
	FailureCode string `json:"failureCode,omitempty"`
	Unsubmitted bool   `json:"unsubmitted,omitempty"`
	Model       string `json:"model,omitempty"`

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
	WatchHome bool   `json:"watchHome,omitempty"`
	Mode      string `json:"mode,omitempty"`
	Expected  string `json:"expected,omitempty"`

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
	FailureCode string `json:"failureCode,omitempty"`
	RunNow      bool   `json:"runNow,omitempty"`
	RetrySafe   bool   `json:"retrySafe,omitempty"`
	Revision    string `json:"revision,omitempty"`
	Manual      bool   `json:"manual,omitempty"`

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
	PendingCount *int               `json:"pendingCount,omitempty"`
	Scheduler    *SchedulerSnapshot `json:"scheduler,omitempty"`
	Checks       []string           `json:"checks,omitempty"`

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
	FailureCode string `json:"failureCode,omitempty"`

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

// genzod
type ManualStart struct {
	ID      string `json:"id"`
	At      string `json:"at"`
	NextAt  string `json:"nextAt,omitempty"`
	Status  string `json:"status,omitempty"`
	CheckAt string `json:"checkAt,omitempty"`
	Reason  string `json:"reason,omitempty"`
}

// genzod
type ProviderUsage struct {
	Provider    string `json:"provider"`
	Running     int    `json:"running"`
	Limit       int    `json:"limit"`
	Reserved    int    `json:"reserved"`
	DailyLimit  int    `json:"dailyLimit"`
	Succeeded   int    `json:"succeeded"`
	Failed      int    `json:"failed"`
	Recoveries  int    `json:"recoveries"`
	RetryAt     string `json:"retryAt,omitempty"`
	FailureCode string `json:"failureCode,omitempty"`
}

// genzod
type WorkflowSummary struct {
	Name   string `json:"name"`
	Status string `json:"status"`
	RunID  string `json:"runId,omitempty"`
	Detail string `json:"detail,omitempty"`
}

// genzod
type SchedulerSnapshot struct {
	Mode            string            `json:"mode"`
	Running         int               `json:"running"`
	Limit           int               `json:"limit"`
	Waiting         int               `json:"waiting"`
	Day             string            `json:"day"`
	EstimatedMicros int               `json:"estimatedMicros"`
	Providers       []ProviderUsage   `json:"providers,omitempty"`
	Workflows       []WorkflowSummary `json:"workflows,omitempty"`
	Warning         string            `json:"warning,omitempty"`
}

type HomeChanged struct {
	Type    string   `json:"type"`
	Payload struct{} `json:"payload"`
}

func (m HomeChanged) MsgType() string { return "tasks/home_changed" }
