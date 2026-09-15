package httpapi

import (
	"errors"
	"strings"

	"github.com/golang-jwt/jwt/v5"
)

// TokenVerifier checks access tokens issued by identity-service. The gateway
// already verified the token; the service checks again so it never trusts a
// caller that reached it another way.
type TokenVerifier struct {
	secret   []byte
	issuer   string
	audience string
}

func NewTokenVerifier(secret, issuer, audience string) *TokenVerifier {
	return &TokenVerifier{secret: []byte(secret), issuer: issuer, audience: audience}
}

var errInvalidToken = errors.New("invalid access token")

// UserID returns the token subject from an "Authorization: Bearer" header.
func (v *TokenVerifier) UserID(authorization string) (string, error) {
	raw, found := strings.CutPrefix(authorization, "Bearer ")
	if !found || raw == "" {
		return "", errInvalidToken
	}
	claims := jwt.MapClaims{}
	_, err := jwt.ParseWithClaims(raw, claims, func(*jwt.Token) (any, error) { return v.secret, nil },
		jwt.WithValidMethods([]string{"HS256"}),
		jwt.WithIssuer(v.issuer),
		jwt.WithAudience(v.audience),
		jwt.WithExpirationRequired(),
	)
	if err != nil {
		return "", errInvalidToken
	}
	subject, _ := claims.GetSubject()
	if typ, _ := claims["typ"].(string); typ != "access" || subject == "" {
		return "", errInvalidToken
	}
	return subject, nil
}
