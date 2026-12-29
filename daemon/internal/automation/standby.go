package automation

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/google/uuid"
)

// StandbySpool serializes one primary/backup pair on a trusted, synchronous
// shared filesystem. The shared marker excludes older writers. Never
// create the directory or marker here: an unmounted volume must fail closed.
type StandbySpool struct {
	Dir, Cluster, ID, Secret string
	receipt                  string
}

const maxStandbyBytes = 32 << 20

// Receipt uses a separate authenticated payload under the same task lock.
func (s StandbySpool) Receipt(token string) StandbySpool {
	s.receipt = fmt.Sprintf("%x", sha256.Sum256([]byte(token)))
	return s
}

// Update executes a short compare-and-swap with both peers excluded. Returning
// nil bytes leaves the prior value unchanged. Only launch after a nil error.
func (s StandbySpool) Update(change func([]byte) ([]byte, error)) error {
	root, err := os.OpenRoot(s.Dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	marker, err := root.OpenFile(".solo-standby", os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer func() { _ = marker.Close() }()
	if err = lockStandbyVolume(marker); err != nil {
		return err
	}
	cluster, err := io.ReadAll(io.LimitReader(marker, 256))
	if err != nil || s.Cluster == "" || strings.TrimSpace(string(cluster)) != s.Cluster {
		return errors.New("wrong standby volume")
	}
	key, err := hex.DecodeString(s.Secret)
	if err != nil || len(key) != 32 {
		return errors.New("invalid standby key")
	}
	base := fmt.Sprintf("%x", sha256.Sum256([]byte(s.ID)))
	lock, err := root.OpenFile(base+".lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer func() { _ = lock.Close() }()
	if err = lockStandby(lock); err != nil {
		return err
	}
	name := base + ".json"
	if s.receipt != "" {
		name = base + "-" + s.receipt + ".receipt"
	}
	prev, err := s.read(root, name, key)
	if err != nil {
		return err
	}
	next, err := change(prev)
	if err != nil || next == nil {
		return err
	}
	// An explicit empty slice retires an acknowledged receipt only. Never
	// remove the durable control record or the binding lock.
	if s.receipt != "" && len(next) == 0 {
		return root.Remove(name)
	}
	if len(next) > maxStandbyBytes {
		return errors.New("standby item too large")
	}
	return commitStandby(root, name, append(s.sign(key, next), next...))
}

func (s StandbySpool) sign(key, payload []byte) []byte {
	mac := hmac.New(sha256.New, key)
	_, _ = fmt.Fprintf(mac, "solo-standby-v1\x00%s\x00%s\x00", s.Cluster, s.ID)
	if s.receipt != "" {
		_, _ = fmt.Fprintf(mac, "receipt\x00%s\x00", s.receipt)
	}
	_, _ = mac.Write(payload)
	return mac.Sum(nil)
}

func (s StandbySpool) read(root *os.Root, name string, key []byte) ([]byte, error) {
	file, err := root.Open(name)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(io.LimitReader(file, maxStandbyBytes+sha256.Size+1))
	if err != nil {
		return nil, err
	}
	if len(data) <= sha256.Size || len(data) > maxStandbyBytes+sha256.Size || !hmac.Equal(data[:sha256.Size], s.sign(key, data[sha256.Size:])) {
		return nil, errors.New("invalid standby authentication or size")
	}
	return data[sha256.Size:], nil
}

// The file is committed before the directory. Never run a task when a write,
// rename or sync has an ambiguous outcome.
func commitStandby(root *os.Root, name string, data []byte) error {
	tmp := ".tmp-" + uuid.NewString()
	f, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer func() { _ = root.Remove(tmp) }()
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err = root.Rename(tmp, name); err != nil {
		return err
	}
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	defer func() { _ = dir.Close() }()
	return dir.Sync()
}
