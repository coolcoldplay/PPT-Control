// PPT Control serves only the bundled page and a single, authorized local session.
package main

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

//go:embed dist/PPT-Control.html
var page string

const ttl = 3 * time.Minute
const grace = 90 * time.Second
const maxFrame = 512 << 10

func secret() string {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

type wire struct {
	Op      string   `json:"op"`
	Key     string   `json:"key,omitempty"`
	Code    string   `json:"code,omitempty"`
	URLs    []string `json:"urls,omitempty"`
	Channel string   `json:"channel,omitempty"`
	Data    string   `json:"data,omitempty"`
}

type peer struct {
	conn *websocket.Conn
	mu   sync.Mutex
}

func (p *peer) send(m wire) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	return p.conn.WriteJSON(m)
}
func (p *peer) end() {
	if p != nil {
		p.send(wire{Op: "ended"})
		p.conn.Close()
	}
}

type room struct {
	secureHost string
	sync.Mutex
	port                               string
	host, phone, pending               *peer
	hostKey, invite, code, resume, pin string
	badPins                            int
	deadline                           time.Time
	lastHost                           time.Time
	once                               bool
	stop                               context.CancelFunc
}

func addresses(port string) []string {
	type address struct {
		url  string
		rank int
	}
	var addrs []address
	interfaces, _ := net.Interfaces()
	for _, i := range interfaces {
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 || i.Flags&net.FlagPointToPoint != 0 {
			continue
		}
		ips, _ := i.Addrs()
		for _, raw := range ips {
			ip, _, err := net.ParseCIDR(raw.String())
			if err != nil || ip.To4() == nil || !ip.IsPrivate() {
				continue
			}
			rank := 1
			name := strings.ToLower(i.Name)
			if name == "en0" || strings.Contains(name, "wi-fi") || strings.Contains(name, "wlan") || strings.Contains(name, "无线") {
				rank = 0
			}
			if strings.Contains(name, "virtual") || strings.HasPrefix(name, "bridge") || strings.HasPrefix(name, "veth") {
				rank = 2
			}
			addrs = append(addrs, address{"http://" + net.JoinHostPort(ip.String(), port) + "/", rank})
		}
	}
	sort.SliceStable(addrs, func(i, j int) bool { return addrs[i].rank < addrs[j].rank })
	out := []string{}
	for _, a := range addrs {
		out = append(out, a.url)
	}
	return out
}

func (r *room) controllerURLs() []string {
	if r.secureHost != "" {
		return []string{"https://" + r.secureHost + "/"}
	}
	return addresses(r.port)
}

func (r *room) clearInvite() {
	r.invite = ""
	r.pin = ""
	r.badPins = 0
	r.code = ""
	r.pending.end()
	r.pending = nil
}
func (r *room) revoke() {
	r.clearInvite()
	r.resume = ""
	r.phone.end()
	r.phone = nil
}
func (r *room) expire(now time.Time) {
	r.Lock()
	defer r.Unlock()
	if r.invite != "" && !now.Before(r.deadline) {
		r.clearInvite()
		if r.host != nil {
			r.host.send(wire{Op: "expired"})
		}
	}
	if r.host == nil && ((r.once && now.Sub(r.lastHost) > grace) || now.Sub(r.lastHost) > 10*time.Minute) {
		r.stop()
	}
}

// All routing and role changes are serialized. No presentation content is written to disk.
func (r *room) receive(p *peer, m wire, local bool) bool {
	r.Lock()
	defer r.Unlock()
	switch m.Op {
	case "host":
		if !local || m.Key != r.hostKey || p == r.host {
			return false
		}
		if r.host != nil {
			r.host.end()
		}
		r.revoke()
		r.host = p
		r.once = true
		return p.send(wire{Op: "ready"}) == nil
	case "invite":
		if p != r.host {
			return false
		}
		r.revoke()
		r.invite = secret()
		pin, err := rand.Int(rand.Reader, big.NewInt(1000000))
		if err != nil {
			return false
		}
		r.pin = fmt.Sprintf("%06d", pin.Int64())
		r.deadline = time.Now().Add(ttl)
		return p.send(wire{Op: "ticket", Key: r.invite, Code: r.pin, URLs: r.controllerURLs()}) == nil
	case "join", "pin":
		if r.host == nil || r.pending != nil || p == r.host || r.invite == "" || !time.Now().Before(r.deadline) {
			return false
		}
		if m.Op == "pin" {
			if len(m.Key) != 6 || r.pin == "" || m.Key != r.pin {
				r.badPins++
				if r.badPins >= 5 {
					r.clearInvite()
					r.host.send(wire{Op: "expired"})
				}
				return false
			}
		} else if m.Key != r.invite {
			return false
		}
		n, err := rand.Int(rand.Reader, big.NewInt(10000))
		if err != nil {
			return false
		}
		r.pending = p
		r.code = fmt.Sprintf("%04d", n.Int64())
		msg := wire{Op: "verify", Code: r.code}
		return p.send(msg) == nil && r.host.send(msg) == nil
	case "accept":
		if p != r.host {
			return false
		}
		if r.pending == nil || m.Code != r.code || !time.Now().Before(r.deadline) {
			r.clearInvite()
			p.send(wire{Op: "expired"})
			return true
		}
		r.phone = r.pending
		r.pending = nil
		r.clearInvite()
		r.resume = secret()
		r.phone.send(wire{Op: "linked", Key: r.resume})
		return p.send(wire{Op: "linked"}) == nil
	case "resume":
		if p == r.host || p == r.phone || r.host == nil || m.Key == "" || m.Key != r.resume {
			return false
		}
		r.phone.end()
		r.phone = p
		p.send(wire{Op: "linked", Key: r.resume})
		return r.host.send(wire{Op: "linked"}) == nil
	case "cancel":
		if p != r.host {
			return false
		}
		r.revoke()
		return p.send(wire{Op: "ready"}) == nil
	case "leave":
		if p != r.phone {
			return false
		}
		r.revoke()
		if r.host != nil {
			r.host.send(wire{Op: "left"})
		}
		return false
	case "stop":
		if p != r.host {
			return false
		}
		r.stop()
		return false
	case "frame":
		if m.Channel != "control" && m.Channel != "preview" && m.Channel != "pointer" {
			return false
		}
		var dest *peer
		if p == r.host {
			dest = r.phone
		} else if p == r.phone {
			dest = r.host
		} else {
			return false
		}
		if dest != nil {
			if err := dest.send(m); err != nil {
				dest.conn.Close()
			}
		}
		return true
	}
	return false
}

func (r *room) drop(p *peer) {
	r.Lock()
	defer r.Unlock()
	p.conn.Close()
	switch p {
	case r.host:
		r.host = nil
		r.lastHost = time.Now()
		r.revoke()
	case r.phone:
		r.phone = nil
		if r.host != nil {
			r.host.send(wire{Op: "offline"})
		}
	case r.pending:
		r.pending = nil
		r.clearInvite()
		if r.host != nil {
			r.host.send(wire{Op: "expired"})
		}
	}
}

func (r *room) handler(w http.ResponseWriter, req *http.Request) {
	host, port, err := net.SplitHostPort(req.Host)
	addr, _, _ := net.SplitHostPort(req.RemoteAddr)
	ip := net.ParseIP(host)
	remote := net.ParseIP(addr)
	localAddr, _, _ := net.SplitHostPort(req.Context().Value(http.LocalAddrContextKey).(net.Addr).String())
	localIP := net.ParseIP(localAddr)
	validHost := err == nil && port == r.port && host == localAddr && ip != nil && (r.secureHost == "" || ip.IsLoopback())
	scheme, wsScheme := "http://", "ws://"
	if req.TLS != nil {
		validHost = r.secureHost != "" && req.Host == r.secureHost
		scheme, wsScheme = "https://", "wss://"
	}
	if !validHost || !(localIP.IsLoopback() || localIP.IsPrivate()) || !(remote.IsLoopback() || remote.IsPrivate()) || req.Method != "GET" {
		http.Error(w, "仅限本机或私有局域网", 403)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "no-referrer")
	switch req.URL.Path {
	case "/":
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, strings.Replace(strings.Replace(page, "/* LOCAL */", "window.PPT_LOCAL=true", 1), "connect-src 'none'", "connect-src "+wsScheme+req.Host, 1))
		return
	case "/PPT-Control.html":
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="PPT-Control.html"`)
		fmt.Fprint(w, page)
		return
	case "/link":
		if req.Header.Get("Origin") != scheme+req.Host {
			http.Error(w, "origin", 403)
			return
		}
	default:
		http.NotFound(w, req)
		return
	}
	up := websocket.Upgrader{HandshakeTimeout: 5 * time.Second}
	c, err := up.Upgrade(w, req, nil)
	if err != nil {
		return
	}
	p := &peer{conn: c}
	defer r.drop(p)
	c.SetReadLimit(maxFrame)
	c.SetReadDeadline(time.Now().Add(8 * time.Second))
	c.SetPongHandler(func(string) error { return c.SetReadDeadline(time.Now().Add(40 * time.Second)) })
	done := make(chan struct{})
	defer close(done)
	go func() {
		ticker := time.NewTicker(12 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ticker.C:
				if c.WriteControl(websocket.PingMessage, nil, time.Now().Add(3*time.Second)) != nil {
					c.Close()
					return
				}
			}
		}
	}()
	for first := true; ; first = false {
		_, raw, err := c.ReadMessage()
		if err != nil {
			return
		}
		var m wire
		if json.Unmarshal(raw, &m) != nil {
			return
		}
		login := m.Op == "host" || m.Op == "join" || m.Op == "pin" || m.Op == "resume"
		if first != login || !r.receive(p, m, req.TLS == nil && remote.IsLoopback() && ip.IsLoopback()) {
			p.end()
			return
		}
		c.SetReadDeadline(time.Now().Add(40 * time.Second))
	}
}

// Optional venue configuration. The hostname must resolve to this computer
// inside the venue. We never install a CA, generate a trust exception, or
// silently fall back to cleartext when a certificate is misconfigured.
func tlsConfig(name, certFile, keyFile string) (*tls.Config, error) {
	if name == "" && certFile == "" && keyFile == "" {
		return nil, nil
	}
	if name == "" || certFile == "" || keyFile == "" || strings.ContainsAny(name, "/: ?#@\\") {
		return nil, fmt.Errorf("请同时指定 -tls-name、-tls-cert 和 -tls-key，名称不带协议或端口")
	}
	pair, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		return nil, err
	}
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil {
		return nil, err
	}
	if err = leaf.VerifyHostname(name); err != nil {
		return nil, err
	}
	now := time.Now()
	if now.Before(leaf.NotBefore) || !now.Before(leaf.NotAfter) {
		return nil, fmt.Errorf("证书尚未生效或已过期")
	}
	return &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{pair}}, nil
}

func main() {
	quiet := flag.Bool("no-open", false, "仅输出本机地址，不自动打开浏览器")
	name := flag.String("tls-name", "", "手机可访问的局域网域名或私有 IPv4 地址")
	certFile := flag.String("tls-cert", "", "手机信任的 PEM 证书链")
	keyFile := flag.String("tls-key", "", "匹配证书的 PEM 私钥")
	flag.Parse()
	secure, err := tlsConfig(*name, *certFile, *keyFile)
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	bind := "0.0.0.0:0"
	if secure != nil {
		bind = "127.0.0.1:0"
	}
	l, err := net.Listen("tcp4", bind)
	if err != nil {
		log.Fatal(err)
	}
	port := fmt.Sprint(l.Addr().(*net.TCPAddr).Port)
	r := &room{port: port, hostKey: secret(), lastHost: time.Now(), stop: stop}
	srv := &http.Server{Handler: http.HandlerFunc(r.handler), ReadHeaderTimeout: 6 * time.Second, WriteTimeout: 20 * time.Second, IdleTimeout: 45 * time.Second, MaxHeaderBytes: 16384}
	serve := func(listener net.Listener) {
		if err := srv.Serve(listener); err != nil && err != http.ErrServerClosed {
			log.Print(err)
			stop()
		}
	}
	if secure != nil {
		controller, err := net.Listen("tcp4", "0.0.0.0:0")
		if err != nil {
			log.Fatal(err)
		}
		r.secureHost = net.JoinHostPort(*name, fmt.Sprint(controller.Addr().(*net.TCPAddr).Port))
		go serve(tls.NewListener(controller, secure))
	}
	go serve(l)
	url := "http://127.0.0.1:" + port + "/#host=" + r.hostKey
	fmt.Println("PPT Control · 放映时请保持此窗口打开。结束服务可在电脑网页点击「退出」。")
	if *quiet {
		fmt.Println(url)
	} else {
		var cmd *exec.Cmd
		switch runtime.GOOS {
		case "darwin":
			cmd = exec.Command("open", url)
		case "windows":
			cmd = exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", url)
		default:
			cmd = exec.Command("xdg-open", url)
		}
		if err := cmd.Run(); err != nil {
			fmt.Println("请在本机浏览器打开", url)
		}
	}
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			srv.Close()
			r.Lock()
			r.revoke()
			r.host.end()
			r.Unlock()
			return
		case now := <-tick.C:
			r.expire(now)
		}
	}
}
