// Package config reads settings from the environment. A missing setting stops
// the process at startup instead of failing on the first request.
package config

import (
	"log"
	"os"
	"strconv"
)

// Required returns the variable's value or exits.
func Required(name string) string {
	value := os.Getenv(name)
	if value == "" {
		log.Fatalf("%s is required", name)
	}
	return value
}

// Int returns the variable as a positive integer, or fallback when it is unset.
func Int(name string, fallback int) int {
	raw := os.Getenv(name)
	if raw == "" {
		return fallback
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < 1 {
		log.Fatalf("%s must be a positive integer", name)
	}
	return value
}
