package protocol

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestAgentCenter(t *testing.T) {
	m, err := DecodeSessionInboundMessage([]byte(`{"type":"agent_center_request","action":"list","requestId":"abcd"}`))
	if err != nil || m.MsgType() != "agent_center_request" {
		t.Fatal(m, err)
	}
}

func TestProviderDisabledSentExplicitly(t *testing.T) {
	b, _ := json.Marshal(ProviderSnapshotEntry{Provider: "pi", Enabled: false, Status: "ready"})
	if !strings.Contains(string(b), `"enabled":false`) {
		t.Fatal(string(b))
	}
}
