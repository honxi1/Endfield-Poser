#pragma once

#include <windows.h>
#include <winhttp.h>
#include <nlohmann/json.hpp>
#include <cwchar>
#include <functional>
#include <string>
#include <utility>

#pragma comment(lib, "winhttp.lib")

// Synchronous calls for the dedicated companion worker only. No game objects.
namespace companion_speech {
struct Config { std::string baseUrl, key, asrModel, ttsModel, voice; };
struct Result { std::string data, error; };

namespace detail {
constexpr size_t maxWav = 24 * 1024 * 1024;
constexpr size_t maxJson = 64 * 1024;
constexpr size_t maxPcm = 24000 * 2 * 60;  // 60 s of mono PCM16LE
using Cancelled = std::function<bool()>;

inline Result Fail(const char* message) { return {{}, message}; }

inline bool Text(const std::string& s, size_t limit, bool multiline = false) {
    if (s.empty() || s.size() > limit || s.find_first_not_of(" \t\r\n") == s.npos) return false;
    for (unsigned char c : s)
        if (c < 32 && !(multiline && (c == '\t' || c == '\r' || c == '\n'))) return false;
    return MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), int(s.size()), nullptr, 0) > 0;
}

struct Endpoint {
    std::wstring host, path;
    INTERNET_PORT port{};
    bool secure{};
};

inline bool Loopback(const std::wstring& host) {
    if (!_wcsicmp(host.c_str(), L"localhost") || host == L"[::1]" || host == L"::1") return true;
    // Permit the IPv4 loopback range only in unambiguous dotted decimal.
    if (host.compare(0, 4, L"127.") != 0) return false;
    size_t pos = 4;
    for (int part = 0; part < 3; ++part) {
        const size_t first = pos;
        int value = 0;
        while (pos < host.size() && host[pos] >= L'0' && host[pos] <= L'9') {
            value = value * 10 + host[pos++] - L'0';
            if (value > 255) return false;
        }
        if (pos == first || (pos > first + 1 && host[first] == L'0')) return false;
        if (part != 2 && (pos == host.size() || host[pos++] != L'.')) return false;
    }
    return pos == host.size();
}

inline bool ParseEndpoint(const std::string& base, Endpoint& out) {
    // Keep the authority and route literal. No credentials, escapes, fragments,
    // backslashes, query strings, whitespace or embedded control characters.
    if (base.empty() || base.size() > 2048 || base.find_first_not_of(
            "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-_~:/[]") != base.npos)
        return false;
    std::wstring url(base.begin(), base.end());
    URL_COMPONENTS u{};
    u.dwStructSize = sizeof(u);
    u.dwSchemeLength = u.dwHostNameLength = u.dwUrlPathLength = DWORD(-1);
    if (!WinHttpCrackUrl(url.c_str(), DWORD(url.size()), 0, &u) || !u.dwHostNameLength || !u.nPort)
        return false;
    out.host.assign(u.lpszHostName, u.dwHostNameLength);
    out.secure = u.nScheme == INTERNET_SCHEME_HTTPS;
    if (!out.secure && (u.nScheme != INTERNET_SCHEME_HTTP || !Loopback(out.host))) return false;
    out.port = u.nPort;
    out.path.clear();
    if (u.dwUrlPathLength) out.path.assign(u.lpszUrlPath, u.dwUrlPathLength);
    while (!out.path.empty() && out.path.back() == L'/') out.path.pop_back();
    return true;
}

struct Handle {
    HINTERNET value;
    explicit Handle(HINTERNET h) : value(h) {}
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    ~Handle() { if (value) WinHttpCloseHandle(value); }
};

inline bool IsPcm(HINTERNET request) {
    wchar_t value[256]{};
    DWORD size = sizeof(value);
    if (!WinHttpQueryHeaders(request, WINHTTP_QUERY_CONTENT_TYPE, nullptr, value, &size, nullptr))
        return false;
    // Some providers declare the rate and channel count. Reject a conflicting
    // format rather than playing it through the fixed 24 kHz mono device.
    wchar_t* next = nullptr;
    auto mime = wcstok_s(value, L";", &next);
    if (!mime) return false;
    for (auto field = wcstok_s(nullptr, L";", &next); field; field = wcstok_s(nullptr, L";", &next)) {
        std::wstring spec;
        for (; *field; ++field)
            if (*field != L' ' && *field != L'\t' && *field != L'"') spec += *field;
        if ((!_wcsnicmp(spec.c_str(), L"rate=", 5) && spec.substr(5) != L"24000") ||
            (!_wcsnicmp(spec.c_str(), L"channels=", 9) && spec.substr(9) != L"1")) return false;
    }
    value[wcscspn(value, L" \t")] = 0;
    return !_wcsicmp(value, L"audio/pcm") || !_wcsicmp(value, L"audio/x-pcm") ||
           !_wcsicmp(value, L"audio/raw") || !_wcsicmp(value, L"application/octet-stream");
}

inline Result Post(const Config& cfg, bool speech, const std::string& type,
                   std::string& body, const Cancelled& cancelled) {
    const ULONGLONG start = GetTickCount64();
    bool interrupted = false;
    auto stopped = [&] {
        interrupted = cancelled && cancelled();
        return interrupted || GetTickCount64() - start >= 40000;
    };
    auto ioError = [&] {
        const auto code = GetLastError();
        if (interrupted || (cancelled && cancelled())) return Fail("语音请求已取消");
        if (code == ERROR_WINHTTP_TIMEOUT || GetTickCount64() - start >= 40000)
            return Fail("语音服务超时");
        return Fail("语音服务连接失败");
    };
    Endpoint target;
    if (!ParseEndpoint(cfg.baseUrl, target)) return Fail("语音服务地址无效");
    if (cfg.key.size() > 4096) return Fail("语音密钥格式错误");
    for (unsigned char c : cfg.key)
        if (c < 33 || c > 126) return Fail("语音密钥格式错误");
    target.path += speech ? L"/audio/speech" : L"/audio/transcriptions";
    std::wstring headers = L"Content-Type: " + std::wstring(type.begin(), type.end()) + L"\r\n";
    if (!cfg.key.empty()) headers += L"Authorization: Bearer " +
        std::wstring(cfg.key.begin(), cfg.key.end()) + L"\r\n";

    Handle session(WinHttpOpen(L"EndfieldPoser/Voice", WINHTTP_ACCESS_TYPE_NO_PROXY,
                                nullptr, nullptr, 0));
    if (!session.value || !WinHttpSetTimeouts(session.value, 3000, 4000, 5000, 15000)) return ioError();
    Handle connection(WinHttpConnect(session.value, target.host.c_str(), target.port, 0));
    if (!connection.value) return ioError();
    Handle request(WinHttpOpenRequest(connection.value, L"POST", target.path.c_str(), nullptr,
                                      nullptr, nullptr, target.secure ? WINHTTP_FLAG_SECURE : 0));
    const auto h = request.value;
    DWORD disable = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
    if (!h || !WinHttpSetOption(h, WINHTTP_OPTION_DISABLE_FEATURE, &disable, sizeof(disable)))
        return ioError();
    if (stopped() || !WinHttpSendRequest(h, headers.c_str(), DWORD(headers.size()), nullptr, 0,
                                          DWORD(body.size()), 0)) return ioError();
    for (size_t pos = 0; pos < body.size();) {
        const auto left = body.size() - pos;
        DWORD written = 0;
        if (stopped() || !WinHttpWriteData(h, body.data() + pos, DWORD(left > 32768 ? 32768 : left),
                                           &written) || !written) return ioError();
        pos += written;
    }
    if (stopped() || !WinHttpReceiveResponse(h, nullptr) || stopped()) return ioError();
    DWORD status = 0, size = sizeof(status);
    if (!WinHttpQueryHeaders(h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                             nullptr, &status, &size, nullptr)) return ioError();
    // Never forward a provider's error body, response headers or exception text.
    if (status == 401 || status == 403) return Fail("语音服务认证失败");
    if (status == 429) return Fail("语音服务限流或额度不足");
    if (status >= 300 && status < 400) return Fail("语音服务不允许重定向");
    if (status != 200) return Fail("语音服务请求失败");
    if (speech && !IsPcm(h)) return Fail("语音服务未返回原始 PCM");
    const size_t limit = speech ? maxPcm : maxJson;
    DWORD expected = 0;
    size = sizeof(expected);
    const bool sized = WinHttpQueryHeaders(h, WINHTTP_QUERY_CONTENT_LENGTH | WINHTTP_QUERY_FLAG_NUMBER,
                                          nullptr, &expected, &size, nullptr) != FALSE;
    if (sized && expected > limit) return Fail("语音响应过大");
    std::string response;
    if (sized) response.reserve(expected);
    for (;;) {
        char buf[16384];
        DWORD read = 0;
        if (stopped() || !WinHttpReadData(h, buf, sizeof(buf), &read) || stopped()) return ioError();
        if (!read) break;
        if (response.size() + read > limit) return Fail("语音响应过大");
        response.append(buf, read);
    }
    if (response.empty() || (sized && response.size() != expected)) return Fail("语音响应不完整");
    if (speech) {
        if (response == cfg.key || (cfg.key.size() >= 8 && response.find(cfg.key) != response.npos))
            return Fail("语音数据格式错误");
        if (response.size() % 2 || !response.compare(0, 4, "RIFF") ||
            !response.compare(0, 4, "OggS") || !response.compare(0, 4, "fLaC"))
            return Fail("语音数据格式错误");
        return {std::move(response), {}};
    }
    auto json = nlohmann::json::parse(response, nullptr, false);
    if (!json.is_object() || json.contains("error") || !json.contains("text") ||
        !json["text"].is_string()) return Fail("识别结果格式错误");
    auto text = json["text"].get<std::string>();
    if (text.size() > 1000) return Fail("识别文字过长");
    if (!Text(text, 1000, true) || (!cfg.key.empty() && text.find(cfg.key) != text.npos))
        return Fail("未获得有效识别文字");
    return {std::move(text), {}};
}
}  // namespace detail

inline Result Transcribe(const Config& cfg, const std::string& wav,
                         const std::function<bool()>& cancelled) {
    try {
        if (cancelled && cancelled()) return detail::Fail("语音请求已取消");
        if (!detail::Text(cfg.asrModel, 256)) return detail::Fail("识别模型无效");
        if (wav.size() > detail::maxWav) return detail::Fail("录音过大");
        if (wav.size() < 12 || wav.compare(0, 4, "RIFF") || wav.compare(8, 4, "WAVE"))
            return detail::Fail("录音格式错误");
        const auto boundary = "----PoserSpeech" + std::to_string(GetTickCount64());
        if (wav.find(boundary) != wav.npos || cfg.asrModel.find(boundary) != cfg.asrModel.npos)
            return detail::Fail("录音分隔符冲突");
        auto body = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n" +
                    cfg.asrModel + "\r\n--" + boundary +
                    "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\n"
                    "Content-Type: audio/wav\r\n\r\n";
        body.append(wav).append("\r\n--").append(boundary).append("--\r\n");
        return detail::Post(cfg, false, "multipart/form-data; boundary=" + boundary, body, cancelled);
    } catch (...) { return detail::Fail("识别请求失败"); }
}

inline Result Speak(const Config& cfg, const std::string& text, const std::function<bool()>& cancelled) {
    try {
        if (cancelled && cancelled()) return detail::Fail("语音请求已取消");
        if (!detail::Text(cfg.ttsModel, 256) || !detail::Text(cfg.voice, 256))
            return detail::Fail("合成模型或音色无效");
        if (!detail::Text(text, 16384, true)) return detail::Fail("合成文字无效或过长");
        auto body = nlohmann::json{{"model", cfg.ttsModel}, {"voice", cfg.voice}, {"input", text},
                                   {"response_format", "pcm"}}.dump();
        return detail::Post(cfg, true, "application/json", body, cancelled);
    } catch (...) { return detail::Fail("语音合成请求失败"); }
}
}  // namespace companion_speech
