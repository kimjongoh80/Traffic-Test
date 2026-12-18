package gui

import "testing"

func TestIsVirtualName(t *testing.T) {
	virtual := []string{
		"VMware Network Adapter VMnet8", "VirtualBox Host-Only Network",
		"vEthernet (WSL)", "vEthernet (Default Switch)", "docker0", "br-3f2a",
		"utun3", "tun0", "wg0", "TAP-Windows Adapter V9", "Npcap Loopback Adapter",
		"Tailscale", "ZeroTier One [8056c2e21c]", "bridge100", "awdl0", "llw0",
	}
	physical := []string{"Wi-Fi 2", "Ethernet", "이더넷", "en0", "eth0", "enp3s0", "wlan0", "Wi-Fi", "Local Area Connection"}
	for _, n := range virtual {
		if !isVirtualName(n) {
			t.Errorf("%q should be virtual", n)
		}
	}
	for _, n := range physical {
		if isVirtualName(n) {
			t.Errorf("%q should be physical", n)
		}
	}
}
