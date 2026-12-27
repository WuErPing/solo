package automation

import (
	"encoding/json"
	"errors"
)

// Verdict distinguishes an explicit rejection from an unavailable reviewer.
// Only a rejection can authorize another worker call.
func Verdict(text string) (bool, string, error) {
	var verdict struct {
		Passed *bool  `json:"passed"`
		Reason string `json:"reason"`
	}
	if json.Unmarshal([]byte(text), &verdict) != nil || verdict.Passed == nil {
		return false, "", errors.New("reviewer did not return a valid verdict")
	}
	return *verdict.Passed, verdict.Reason, nil
}
