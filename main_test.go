package main

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestExpiredTickets(t *testing.T) {
	now := time.Now()
	r := &room{invite: "once", pin: "012345", deadline: now.Add(-time.Second), lastHost: now, host: &peer{}}
	if r.receive(&peer{}, wire{Op: "join", Key: "once"}, false) || r.receive(&peer{}, wire{Op: "pin", Key: "012345"}, false) {
		t.Fatal("expired login")
	}
	r.host = nil
	r.expire(now)
	if r.invite != "" || r.pin != "" {
		t.Fatal("stale credentials retained")
	}
}
func TestRoomRequiresLocalPresenter(t *testing.T) {
	r := &room{hostKey: "key", lastHost: time.Now()}
	if r.receive(&peer{}, wire{Op: "host", Key: "key"}, false) || r.receive(&peer{}, wire{Op: "host", Key: "wrong"}, true) {
		t.Fatal("unauthorized presenter")
	}
	if r.receive(&peer{}, wire{Op: "resume"}, false) {
		t.Fatal("missing session")
	}
	if r.receive(&peer{}, wire{Op: "frame", Channel: "control"}, false) {
		t.Fatal("unpaired messages")
	}
	if _, err := tlsConfig("example.com", "", ""); err == nil {
		t.Fatal("partial TLS configuration")
	}
}
func TestSecureControllerAndPinLimit(t *testing.T) {
	r := &room{hostKey: secret(), lastHost: time.Now()}
	handler := http.HandlerFunc(r.handler)
	plain := httptest.NewUnstartedServer(handler)
	secure := httptest.NewUnstartedServer(handler)
	_, r.port, _ = net.SplitHostPort(plain.Listener.Addr().String())
	r.secureHost = secure.Listener.Addr().String()
	plain.Start()
	secure.StartTLS()
	defer plain.Close()
	defer secure.Close()
	client := secure.Client()
	resp, err := client.Get(secure.URL)
	if err != nil {
		t.Fatal(err)
	}
	buf, err := io.ReadAll(resp.Body)
	resp.Body.Close()
	if err != nil || resp.StatusCode != 200 || !strings.Contains(string(buf), "connect-src wss://"+r.secureHost) {
		t.Fatal("secure controller unavailable", err, resp.StatusCode)
	}
	// Trust only the ephemeral certificate supplied by httptest in this test process.
	d := websocket.Dialer{TLSClientConfig: client.Transport.(*http.Transport).TLSClientConfig.Clone(), HandshakeTimeout: 3 * time.Second}
	connect := func(url string) *websocket.Conn {
		t.Helper()
		ws, _, err := d.Dial("ws"+url[4:]+"/link", http.Header{"Origin": []string{url}})
		if err != nil {
			t.Fatal(err)
		}
		ws.SetReadDeadline(time.Now().Add(5 * time.Second))
		t.Cleanup(func() { ws.Close() })
		return ws
	}
	read := func(c *websocket.Conn, op string) wire {
		t.Helper()
		var msg wire
		if err := c.ReadJSON(&msg); err != nil || msg.Op != op {
			t.Fatal("expected", op, "got", msg.Op, err)
		}
		return msg
	}
	write := func(c *websocket.Conn, m wire) {
		t.Helper()
		if err := c.WriteJSON(m); err != nil {
			t.Fatal(err)
		}
	}
	presenter := connect(plain.URL)
	write(presenter, wire{Op: "host", Key: r.hostKey})
	read(presenter, "ready")
	write(presenter, wire{Op: "invite"})
	ticket := read(presenter, "ticket")
	if len(ticket.URLs) != 1 || ticket.URLs[0] != secure.URL+"/" || len(ticket.Code) != 6 {
		t.Fatal("bad invitation")
	}
	for range 5 {
		visitor := connect(secure.URL)
		wrong := "000000"
		if ticket.Code == wrong {
			wrong = "111111"
		}
		write(visitor, wire{Op: "pin", Key: wrong})
		read(visitor, "ended")
	}
	read(presenter, "expired")
	old := connect(secure.URL)
	write(old, wire{Op: "join", Key: ticket.Key})
	read(old, "ended")
	write(presenter, wire{Op: "invite"})
	ticket = read(presenter, "ticket")
	phone := connect(secure.URL)
	write(phone, wire{Op: "pin", Key: ticket.Code})
	a, b := read(phone, "verify"), read(presenter, "verify")
	if a.Code != b.Code || len(a.Code) != 4 {
		t.Fatal("different pairing codes")
	}
	write(presenter, wire{Op: "accept", Code: a.Code})
	read(presenter, "linked")
	read(phone, "linked")
	write(phone, wire{Op: "frame", Channel: "pointer", Data: "sample"})
	if got := read(presenter, "frame"); got.Data != "sample" || got.Channel != "pointer" {
		t.Fatal("lost pointer")
	}
}
