package main

import (
	"cmp"
	"context"
	"log/slog"
	"os"
	"os/signal"
	"strconv"
	"syscall"

	"arena/server/internal/game"
	"arena/server/internal/web"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	seconds, _ := strconv.Atoi(os.Getenv("MATCH_SECONDS"))
	archive, err := game.OpenArchive(cmp.Or(os.Getenv("DATA_DIR"), "/data"))
	if err == nil {
		err = web.Serve(ctx, ":8000", game.NewLobby(ctx, archive, seconds).Handler())
	}
	if err != nil {
		slog.Error("stopped", "err", err)
		os.Exit(1)
	}
}
