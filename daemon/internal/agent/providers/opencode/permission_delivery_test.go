package opencode

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/WuErPing/solo/protocol"
)

func TestFailedPermissionDeliveryRemainsPending(t *testing.T) {
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "unavailable", http.StatusServiceUnavailable)
	}))
	defer endpoint.Close()
	session := newTestOpenCodeSessionForTranslate(t)
	session.baseURL = endpoint.URL
	for _, kind := range []string{"tool", "question"} {
		session.pendingPerms[kind] = pendingPermission{kind: kind}
		if err := session.RespondPermission(kind, protocol.AgentPermissionResponse{Behavior: "deny"}); err == nil {
			t.Fatal("delivery error not reported")
		}
		if _, ok := session.pendingPerms[kind]; !ok {
			t.Fatal("lost pending request after unsuccessful delivery")
		}
	}
}
