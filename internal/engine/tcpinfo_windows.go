package engine

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

// sioTCPInfo is SIO_TCP_INFO, _WSAIORW(IOC_VENDOR, 39), Windows 10 1703+.
const sioTCPInfo = 0xD8000027

// tcpInfoV0 mirrors TCP_INFO_v0 from mstcpip.h.
type tcpInfoV0 struct {
	State             int32
	Mss               uint32
	ConnectionTimeMs  uint64
	TimestampsEnabled uint8
	RttUs             uint32
	MinRttUs          uint32
	BytesInFlight     uint32
	Cwnd              uint32
	SndWnd            uint32
	RcvWnd            uint32
	RcvBuf            uint32
	BytesOut          uint64
	BytesIn           uint64
	BytesReordered    uint32
	BytesRetrans      uint32
	FastRetrans       uint32
	DupAcksIn         uint32
	TimeoutEpisodes   uint32
	SynRetrans        uint8
}

func sockRetrans(fd uintptr) (retrans, sent uint64, ok bool) {
	var ver uint32 // TCP_INFO_v0
	var info tcpInfoV0
	var n uint32
	err := windows.WSAIoctl(windows.Handle(fd), sioTCPInfo,
		(*byte)(unsafe.Pointer(&ver)), uint32(unsafe.Sizeof(ver)),
		(*byte)(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)), &n, nil, 0)
	if err != nil || n < uint32(unsafe.Offsetof(info.FastRetrans)) {
		return 0, 0, false
	}
	return uint64(info.BytesRetrans), info.BytesOut, true
}
