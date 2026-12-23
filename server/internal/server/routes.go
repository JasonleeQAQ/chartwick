package server

import "net/http"

// A feature adds its routes to the server. Every routes_*.go file registers
// one from init, so a new feature is one new file:
//
//	func init() { register((*Server).routesNotes) }
//
//	func (s *Server) routesNotes() {
//		s.handle("GET /api/notes", s.handleListNotes)
//	}
type feature func(*Server)

var features []feature

func register(f feature) { features = append(features, f) }

// Route is one registered pattern; the auth test walks all of them.
type Route struct {
	Pattern string // as http.ServeMux takes it: "GET /api/bars"
	Public  bool   // answers without a session
}

// Routes lists every registered route.
func (s *Server) Routes() []Route { return append([]Route(nil), s.routes...) }

// handle registers a route that needs a session (checked in ServeHTTP).
func (s *Server) handle(pattern string, h http.HandlerFunc) {
	s.routes = append(s.routes, Route{Pattern: pattern})
	s.mux.HandleFunc(pattern, h)
}

// handlePublic registers a route that answers without a session. Think twice:
// the auth test keeps the list of allowed public routes.
func (s *Server) handlePublic(pattern string, h http.HandlerFunc) {
	s.routes = append(s.routes, Route{Pattern: pattern, Public: true})
	s.public[pattern] = true
	s.mux.HandleFunc(pattern, h)
}
