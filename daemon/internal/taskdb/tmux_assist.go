package taskdb

import (
	"database/sql"
	"errors"
)

// Keep the bounded assistant journal next to the scheduler's durable state.
// Its lifecycle is independent of schedules, so it has no synthetic task IDs.
func (db *DB) LoadAssistant() ([]byte, error) {
	if _, err := db.sql.Exec("CREATE TABLE IF NOT EXISTS tmux_assist(id INTEGER PRIMARY KEY CHECK(id=1), journal BLOB NOT NULL)"); err != nil {
		return nil, err
	}
	var data []byte
	err := db.sql.QueryRow("SELECT journal FROM tmux_assist WHERE id=1").Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return data, err
}

func (db *DB) SaveAssistant(data []byte) error {
	_, err := db.sql.Exec("INSERT INTO tmux_assist(id,journal) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET journal=excluded.journal", data)
	return err
}
