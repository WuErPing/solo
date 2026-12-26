package agent

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"

	"github.com/WuErPing/solo/protocol"
)

// A receipt records durable admission, not provider completion. Retain a
// bounded retry window without persisting another copy of message contents.
const receiptLimit = 256

type messageReceipt struct {
	ID     string `json:"id"`
	Digest string `json:"digest"`
}

func appendReceipt(previous []messageReceipt, next messageReceipt) []messageReceipt {
	if len(previous) >= receiptLimit {
		previous = previous[len(previous)-receiptLimit+1:]
	}
	return append(previous[:len(previous):len(previous)], next)
}

func newReceipt(id, text string, images []protocol.ImageAttachment, attachments []protocol.AgentAttachment) (*messageReceipt, error) {
	if id == "" {
		return nil, nil
	}
	if len(id) > 256 {
		return nil, fmt.Errorf("message ID too long")
	}
	body, err := json.Marshal(protocol.SendAgentMessageRequest{Text: text, Images: images, Attachments: attachments})
	if err != nil {
		return nil, err
	}
	return &messageReceipt{ID: id, Digest: fmt.Sprintf("%x", sha256.Sum256(body))}, nil
}

func (m *AgentManager) receipt(agentID, id string) *messageReceipt {
	if record := m.storage.Get(agentID); record != nil {
		for _, r := range record.MessageReceipts {
			if r.ID == id {
				return &r
			}
		}
	}
	return nil
}

func (m *AgentManager) HasMessageReceipt(agentID, id string) bool {
	return id != "" && m.receipt(agentID, id) != nil
}
