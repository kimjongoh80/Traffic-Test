package gui

import (
	"net"
	"sort"
	"strings"
)

// NetIf is one address of this PC, labelled so the GUI can show the
// addresses that matter first and fold away virtual adapters (VMware,
// VirtualBox, Hyper-V, WSL, Docker, VPN ...) that a PC may have many of.
type NetIf struct {
	IP      string `json:"ip"`
	Name    string `json:"name"`
	V6      bool   `json:"v6"`
	Virtual bool   `json:"virtual"`
	Primary bool   `json:"primary"` // the address the default route uses
}

// virtualHints are lower-case substrings of adapter names that belong to
// virtual machines, containers, VPNs and other software adapters.
var virtualHints = []string{
	"vmware", "vmnet", "virtualbox", "vbox", "hyper-v", "vethernet", "wsl",
	"docker", "br-", "veth", "virbr", "lxc", "lxd", "cni", "flannel", "podman",
	"zerotier", "tailscale", "wireguard", "wg", "tun", "tap", "utun", "ppp",
	"openvpn", "fortinet", "forticlient", "anyconnect", "cisco", "pangp",
	"globalprotect", "npcap", "loopback", "pseudo", "bluetooth", "awdl",
	"llw", "bridge", "anpi", "ap1", "gif", "stf", "parallels", "vnic",
	"virtual", "hamachi", "radmin", "teredo", "isatap",
}

func isVirtualName(name string) bool {
	n := strings.ToLower(name)
	for _, h := range virtualHints {
		if strings.Contains(n, h) {
			// "wg"/"tun"/"tap"/"gif"/"stf"/"ap1" are only meaningful as a
			// name prefix (wg0, tun0, utun3, gif0); avoid matching words.
			switch h {
			case "wg", "tun", "tap", "gif", "stf", "ap1", "llw", "br-", "cni", "ppp":
				if !strings.HasPrefix(n, h) {
					continue
				}
			}
			return true
		}
	}
	return false
}

// primaryIP returns the local address the OS would use to reach the
// internet (no packet is sent: a UDP "connect" only picks a route).
func primaryIP() string {
	c, err := net.Dial("udp4", "192.0.2.1:9") // TEST-NET-1, never routed to anyone
	if err != nil {
		return ""
	}
	defer c.Close()
	if a, ok := c.LocalAddr().(*net.UDPAddr); ok {
		return a.IP.String()
	}
	return ""
}

// localInterfaces lists the usable addresses of this PC, sorted with the
// primary one first, then physical adapters, then virtual ones; all IPv4
// addresses come before IPv6 ones.
func localInterfaces() []NetIf {
	prim := primaryIP()
	var out []NetIf
	ifs, _ := net.Interfaces()
	for _, ifc := range ifs {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		virt := isVirtualName(ifc.Name)
		addrs, _ := ifc.Addrs()
		for _, ad := range addrs {
			ipn, ok := ad.(*net.IPNet)
			if !ok || ipn.IP.IsLinkLocalUnicast() || ipn.IP.IsLoopback() {
				continue
			}
			ip := ipn.IP.String()
			out = append(out, NetIf{
				IP: ip, Name: ifc.Name, V6: ipn.IP.To4() == nil,
				Virtual: virt, Primary: ip == prim,
			})
		}
	}
	rank := func(n NetIf) int {
		r := 0
		if !n.Primary {
			r += 1
		}
		if n.Virtual {
			r += 2
		}
		if n.V6 {
			r += 4
		}
		return r
	}
	sort.SliceStable(out, func(i, j int) bool { return rank(out[i]) < rank(out[j]) })
	return out
}
