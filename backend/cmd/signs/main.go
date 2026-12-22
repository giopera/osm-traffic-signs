// Command signs runs the backend of the road signs map (signs.giope.re).
//
//	signs serve        HTTP API on LISTEN_ADDR (default :8000); also keeps the
//	                   OSM feed registered with the OSM updater
//	signs osm-feed     register the OSM feed now and print its status
//	signs healthcheck  exit 0 if the local API answers /healthz
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/giopera/osm-traffic-signs/backend/internal/api"
	"github.com/giopera/osm-traffic-signs/backend/internal/config"
	"github.com/giopera/osm-traffic-signs/backend/internal/feed"
)

const usage = "usage: signs serve | osm-feed | healthcheck"

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	cmd := ""
	if len(os.Args) == 2 {
		cmd = os.Args[1]
	}
	var err error
	switch cmd {
	case "serve":
		err = serve(ctx)
	case "osm-feed":
		var status string
		if status, err = feed.NewRegistrar(config.Load()).Register(ctx); err == nil {
			fmt.Println(status)
		}
	case "healthcheck":
		err = healthcheck()
	default:
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
	if err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func serve(ctx context.Context) error {
	cfg := config.Load()
	pcfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		return err
	}
	pcfg.MaxConns = 10
	// A down database answers 503 quickly.
	pcfg.ConnConfig.ConnectTimeout = 5 * time.Second
	// Connects on first use, so the API starts (and answers 503) without the database.
	pool, err := pgxpool.NewWithConfig(ctx, pcfg)
	if err != nil {
		return err
	}
	defer pool.Close()

	registrar := feed.NewRegistrar(cfg)
	go registrar.Run(ctx)

	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           api.New(cfg, pool, registrar),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	failed := make(chan error, 1)
	go func() { failed <- srv.ListenAndServe() }()
	slog.Info("API listening", "addr", cfg.ListenAddr)
	select {
	case err := <-failed:
		return err
	case <-ctx.Done():
	}
	sctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(sctx); err != nil && !errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return nil
}

func healthcheck() error {
	addr := config.Load().ListenAddr
	if strings.HasPrefix(addr, ":") {
		addr = "127.0.0.1" + addr
	}
	resp, err := (&http.Client{Timeout: 5 * time.Second}).Get("http://" + addr + "/healthz")
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("healthz: HTTP %d", resp.StatusCode)
	}
	return nil
}
