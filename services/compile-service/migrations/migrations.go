// Package migrations embeds the SQL schema so both binaries can apply it at startup.
package migrations

import "embed"

//go:embed *.sql
var FS embed.FS
