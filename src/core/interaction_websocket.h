#pragma once
// Included by web_server.cpp after Winsock and its socket write helper.
#include "game/interaction_motion.h"
#include <bcrypt.h>
#include <wincrypt.h>
#pragma comment(lib, "bcrypt.lib")
#pragma comment(lib, "crypt32.lib")

namespace interaction_ws {
constexpr size_t MaxMessage = 64 * 1024;

inline bool LocalOrigin(const std::string &origin) {
  for (const std::string prefix : {"http://localhost", "http://127.0.0.1"}) {
    if (origin == prefix) return true;
    if (origin.compare(0, prefix.size()+1, prefix+":") != 0) continue;
    const auto port = origin.substr(prefix.size()+1);
    if (port.empty() || port.size() > 5 ||
        port.find_first_not_of("0123456789") != std::string::npos) return false;
    const auto value = std::stoi(port);
    return value > 0 && value <= 65535;
  }
  return false;
}
inline std::string Base64(const BYTE *bytes, DWORD size) {
  char output[64]{};
  DWORD length = sizeof(output);
  if (!CryptBinaryToStringA(bytes, size, CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF, output, &length))
    return {};
  return output;
}
inline std::string UpgradeAccept(const poser_http::Request &request) {
  if (request.method != "GET" || request.bodySize || request.bytes.substr(0, request.bytes.find("\r\n")).find(" HTTP/1.1") == std::string::npos)
    return {};
  std::map<std::string,std::string> headers;
  for (size_t at = request.bytes.find("\r\n")+2; at < request.bodyStart-2;) {
    const size_t end = request.bytes.find("\r\n", at), split = request.bytes.find(':', at);
    if (end == std::string::npos || split >= end || split == at) return {};
    const auto name = poser_http::Request::lower(request.bytes.substr(at, split-at));
    if (!headers.emplace(name, poser_http::Request::trim(request.bytes.substr(split+1, end-split-1))).second)
      return {};
    at = end+2;
  }
  if (headers["host"].empty() || !LocalOrigin(headers["origin"]) ||
      poser_http::Request::lower(headers["upgrade"]) != "websocket" ||
      headers["sec-websocket-version"] != "13") return {};
  const auto connections = poser_http::Request::lower(headers["connection"]);
  bool upgrade = false;
  for (size_t off = 0; off < connections.size();) {
    const size_t comma = connections.find(',', off);
    if (poser_http::Request::trim(connections.substr(off, comma-off)) == "upgrade") upgrade = true;
    if (comma == std::string::npos) break;
    off = comma+1;
  }
  if (!upgrade) return {};
  const auto &key = headers["sec-websocket-key"];
  BYTE decoded[16]{}, digest[20]{};
  DWORD decodedSize = sizeof(decoded), digestSize = sizeof(digest);
  if (key.size()!=24 || !CryptStringToBinaryA(key.c_str(), DWORD(key.size()), CRYPT_STRING_BASE64,
      decoded, &decodedSize, nullptr, nullptr) || decodedSize!=16 || Base64(decoded, decodedSize)!=key) return {};
  const std::string input = key+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
  if (!CryptHashCertificate(0, CALG_SHA1, 0, reinterpret_cast<const BYTE *>(input.data()),
      DWORD(input.size()), digest, &digestSize)) return {};
  return Base64(digest, digestSize);
}

inline const std::string &PairCode() {
  static const auto value = [] {
    uint32_t n = 0;
    do {
      if (BCryptGenRandom(nullptr, reinterpret_cast<PUCHAR>(&n), sizeof(n), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0)
        return std::string{};
    } while (n >= 4294000000u);
    return std::to_string(1000000u + n%1000000u).substr(1);
  }();
  return value;
}
inline bool Send(SOCKET socket, unsigned opcode, const std::string &payload) {
  std::string wire(1, char(0x80u | opcode));
  const auto length = payload.size();
  if (length < 126) wire.push_back(char(length));
  else if (length < 65536) {
    wire.push_back(126);
    wire.push_back(char(length >> 8));
    wire.push_back(char(length & 255));
  } else return false;
  return SendHttpBytes(socket, wire + payload);
}
inline bool Close(SOCKET socket, unsigned status) {
  return Send(socket, 8, {char(status >> 8), char(status & 255)});
}
inline bool SendUpgrade(SOCKET socket, const std::string &accept) {
  const DWORD timeout = 250;
  setsockopt(socket,SOL_SOCKET,SO_SNDTIMEO,reinterpret_cast<const char *>(&timeout),sizeof(timeout));
  return SendHttpBytes(socket, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "+accept+"\r\n\r\n");
}
inline void ErrorAndClose(SOCKET socket, const char *code) {
  if (Send(socket,1,interaction::ErrorMessage(code).dump())) Close(socket,1008);
}

struct Message { unsigned opcode = 0; std::string data; };
class Reader {
  std::string fragmented_;
  bool continuing_ = false;
public:
  enum class Result { Wait, Part, Ready, Error };
  Result next(std::string &wire, Message &message) {
    if (wire.size()<2) return Result::Wait;
    const unsigned a = uint8_t(wire[0]), b = uint8_t(wire[1]), opcode = a & 15;
    const bool fin = (a & 128) != 0, control = opcode >= 8;
    if ((a & 112) || !(b & 128) || (opcode != 0 && opcode != 1 && opcode != 8 && opcode != 9 && opcode != 10))
      return Result::Error;
    size_t length = b & 127, offset = 2;
    if (control && (!fin || length > 125)) return Result::Error;
    if (length == 126 || length == 127) {
      const size_t count = length == 126 ? 2 : 8;
      if (wire.size() < offset+count) return Result::Wait;
      length = 0;
      for (size_t i = 0; i < count; ++i) {
        length = length*256 + uint8_t(wire[offset++]);
        if (length > MaxMessage) return Result::Error;
      }
      if (length < (count==2 ? 126u : 65536u)) return Result::Error;
    }
    if (wire.size() < offset+4+length) return Result::Wait;
    std::string part = wire.substr(offset+4, length);
    for (size_t i = 0; i < length; ++i) part[i] ^= wire[offset+(i&3)];
    wire.erase(0, offset+4+length);
    if (control) {
      if (opcode == 8 && length == 1) return Result::Error;
      message = {opcode,std::move(part)};
      return Result::Ready;
    }
    if ((opcode == 0) != continuing_ || fragmented_.size()+part.size() > MaxMessage)
      return Result::Error;
    fragmented_ += part;
    continuing_ = !fin;
    if (continuing_) return Result::Part;
    message = {1,std::move(fragmented_)};
    fragmented_.clear();
    return Result::Ready;
  }
};

template<class IsStopping>
void Serve(SOCKET socket, uint64_t id, const std::string &accept, std::string wire, IsStopping stopping) {
  if (PairCode().empty() || !SendUpgrade(socket,accept)) return;
  const int immediate = 1;
  setsockopt(socket,IPPROTO_TCP,TCP_NODELAY,reinterpret_cast<const char *>(&immediate),sizeof(immediate));
  auto &bus = interaction::Bus();
  interaction::Receiver receiver(bus,id);
  Reader reader;
  const double deadline = interaction::Now()+3;
  interaction::ControlWire controlWire;
  auto sendJson = [socket](const interaction::Json &message) { return Send(socket,1,message.dump()); };
  while (!stopping()) {
    if (bus.disconnect.load() == id) {
      if (controlWire.revoke("panel_disconnect",sendJson)) Close(socket,1000);
      return;
    }
    if (!receiver.paired() && interaction::Now() >= deadline) { ErrorAndClose(socket,"hello_timeout"); return; }
    interaction::Control control;
    if (receiver.paired() && bus.control.read(control) && control.session == id &&
        !controlWire.update(control,sendJson)) return;
    if (!controlWire.pump(bus,interaction::Now(),sendJson)) return;
    Message message;
    switch (reader.next(wire,message)) {
      case Reader::Result::Error: Close(socket,1002); return;
      case Reader::Result::Part: continue;
      case Reader::Result::Ready:
        if (message.opcode == 8) { Send(socket,8,message.data); return; }
        if (message.opcode == 9 && !Send(socket,10,message.data)) return;
        if (message.opcode == 1) {
          try {
            const auto answer = receiver.message(interaction::Json::parse(message.data),PairCode(),interaction::Now());
            if (!answer.is_null() && !Send(socket,1,answer.dump())) return;
          } catch (const interaction::ProtocolError &e) {
            ErrorAndClose(socket,e.what()); return;
          } catch (const std::exception &) {
            ErrorAndClose(socket,receiver.paired()?"invalid_message":"invalid_hello"); return;
          }
        }
        continue;
      case Reader::Result::Wait: break;
    }
    fd_set read;
    FD_ZERO(&read); FD_SET(socket,&read);
    timeval timeout{0,controlWire.waitMicros(interaction::Now())};
    const int ready = select(0,&read,nullptr,nullptr,&timeout);
    if (ready < 0) return;
    if (!ready) continue;
    char buffer[8192];
    const int size = recv(socket,buffer,sizeof(buffer),0);
    if (size <= 0) return;
    wire.append(buffer,size_t(size));
  }
}
} // namespace interaction_ws
