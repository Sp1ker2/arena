package game

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
)

// Store keeps small files by their names. A file is written whole or not at all.
type Store interface {
	Read(name string) ([]byte, error)
	Write(name string, data []byte, secret bool) error
	Remove(name string) error
	List(ending string) ([]string, error) // sorted
}

// Folder is a Store on the disk.
type Folder string

func (f Folder) path(name string) string { return filepath.Join(string(f), name) }

func (f Folder) Read(name string) ([]byte, error) { return os.ReadFile(f.path(name)) }
func (f Folder) Remove(name string) error         { return os.Remove(f.path(name)) }

func (f Folder) Write(name string, data []byte, secret bool) error {
	mode := os.FileMode(0o644)
	if secret {
		mode = 0o600
	}
	path := f.path(name)
	if err := os.WriteFile(path+".tmp", data, mode); err != nil {
		return err
	}
	return os.Rename(path+".tmp", path)
}

func (f Folder) List(ending string) ([]string, error) {
	paths, err := filepath.Glob(f.path("*" + ending))
	names := make([]string, len(paths))
	for i, p := range paths {
		names[i] = filepath.Base(p)
	}
	slices.Sort(names)
	return names, err
}

// Memory is a Store for a place without a disk. Changed tells about every new
// file, and about a removed one with nil.
type Memory struct {
	Changed func(name string, data []byte)
	mu      sync.Mutex
	files   map[string][]byte
}

func NewMemory(files map[string][]byte, changed func(string, []byte)) *Memory {
	return &Memory{Changed: changed, files: files}
}

func (m *Memory) Read(name string) ([]byte, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if data, ok := m.files[name]; ok {
		return data, nil
	}
	return nil, os.ErrNotExist
}

func (m *Memory) Write(name string, data []byte, _ bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.files[name] = data
	m.Changed(name, data)
	return nil
}

func (m *Memory) Remove(name string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.files[name]; !ok {
		return os.ErrNotExist
	}
	delete(m.files, name)
	m.Changed(name, nil)
	return nil
}

func (m *Memory) List(ending string) ([]string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	names := []string{}
	for name := range m.files {
		if strings.HasSuffix(name, ending) {
			names = append(names, name)
		}
	}
	slices.Sort(names)
	return names, nil
}
