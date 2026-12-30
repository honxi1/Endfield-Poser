#pragma once

#include <windows.h>
#include <bcrypt.h>
#include <cstring>
#pragma comment(lib, "bcrypt.lib")
#include <chrono>
#include <cwchar>
#include <string>
#include <vector>

namespace interaction_local {

// Single worker owns the process and both ends of the request/response protocol.
class Process final {
    struct Handle {
        HANDLE value = nullptr;
        Handle() = default;
        Handle(const Handle&) = delete;
        Handle& operator=(const Handle&) = delete;
        ~Handle() { close(); }
        void close() {
            if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value);
            value = nullptr;
        }
    };

    static constexpr const wchar_t* systemNode = L"C:\\Program Files\\nodejs\\node.exe";
    bool bundled_ = false;
    static constexpr size_t maxLine = 64 * 1024;
    Handle process_, input_, output_, wake_;
    std::string pending_;
    bool outstanding_ = false;
    const char* error_ = "";

    bool fail(const char* reason) {
        error_ = reason;
        return false;
    }

    // Sleep(1) can cost a full 15.6 ms Windows clock tick. A private one-shot
    // timer keeps polling local to the worker without changing host resolution.
    static HANDLE createTimer() {
        // CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, Windows 10 1803 and later.
        return CreateWaitableTimerExW(nullptr, nullptr, 0x2, TIMER_MODIFY_STATE | SYNCHRONIZE);
    }

    static void pauseFor(HANDLE timer, unsigned ms, bool halfTick = false) {
        LARGE_INTEGER due{};
        due.QuadPart = halfTick ? -5000 : -10000LL * ms; // relative, 100-ns units
        if (timer && SetWaitableTimer(timer, &due, 0, nullptr, nullptr, FALSE))
            WaitForSingleObject(timer, ms + 1);
        else
            Sleep(ms);
    }

    // Deployment supplies the trusted path. Reject device paths, network shares,
    // alternate streams and redirections through symlinks or directory junctions.
    static bool localFile(const std::wstring& path, Handle& file, DWORD mode=FILE_READ_ATTRIBUTES) {
        if (path.size() < 4 || path[1] != L':' || path[2] != L'\\' ||
            path.find_first_of(L"\":\r\n", 2) != std::wstring::npos ||
            path.find(L'\0') != std::wstring::npos ||
            GetDriveTypeW(path.substr(0, 3).c_str()) != DRIVE_FIXED) return false;
        file.value = CreateFileW(path.c_str(), mode, FILE_SHARE_READ,
                                 nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (file.value == INVALID_HANDLE_VALUE || GetFileType(file.value) != FILE_TYPE_DISK)
            return false;
        const std::wstring expected = L"\\\\?\\" + path;
        std::vector<wchar_t> actual(expected.size() + 1);
        DWORD n = GetFinalPathNameByHandleW(file.value, actual.data(),
                                            static_cast<DWORD>(actual.size()), 0);
        return n == expected.size() && _wcsicmp(expected.c_str(), actual.data()) == 0;
    }

    // The portable kit contains the signed Windows x64 Node 24.14.0 binary.
    // Verify it on the solver worker, keeping the same read-only lease until launch.
    static bool verifiedRuntime(HANDLE file) {
        constexpr unsigned char expected[] = {
            0x63,0xc2,0x59,0xc8,0x1e,0x5d,0x47,0x2b,0x5f,0x11,0xc8,0xd5,0x06,0x07,0x01,0x30,
            0xcb,0x04,0xa1,0xec,0xf8,0x4b,0x80,0x37,0x7a,0x34,0xed,0x6e,0xc9,0x04,0x80,0x88
        };
        LARGE_INTEGER size{};
        if (!GetFileSizeEx(file,&size) || size.QuadPart!=91380224) return false;
        BCRYPT_ALG_HANDLE algorithm=nullptr;
        BCRYPT_HASH_HANDLE hash=nullptr;
        if (BCryptOpenAlgorithmProvider(&algorithm,BCRYPT_SHA256_ALGORITHM,nullptr,0)<0) return false;
        bool ok=BCryptCreateHash(algorithm,&hash,nullptr,0,nullptr,0,0)>=0;
        unsigned char bytes[32768],digest[sizeof(expected)]{};
        while (ok) {
            DWORD n=0;
            if (!ReadFile(file,bytes,sizeof(bytes),&n,nullptr)) {ok=false;break;}
            if (!n) break;
            ok=BCryptHashData(hash,bytes,n,0)>=0;
        }
        ok=ok && BCryptFinishHash(hash,digest,sizeof(digest),0)>=0 &&
           std::memcmp(expected,digest,sizeof(expected))==0;
        if (hash) BCryptDestroyHash(hash);
        BCryptCloseAlgorithmProvider(algorithm,0);
        return ok;
    }

public:
    Process() = default;
    Process(const Process&) = delete;
    Process& operator=(const Process&) = delete;
    ~Process() { stop(); }
    const char* error() const { return error_; }
    bool bundled() const { return bundled_; }
    static void wait(unsigned ms) {
        if (!ms) { Sleep(0); return; }
        Handle timer;
        timer.value = createTimer();
        pauseFor(timer.value, ms < INFINITE - 1 ? ms : INFINITE - 2);
    }

    bool alive() const {
        return process_.value && WaitForSingleObject(process_.value, 0) == WAIT_TIMEOUT;
    }

    void stop() {
        input_.close();
        output_.close();
        wake_.close();
        if (process_.value && WaitForSingleObject(process_.value, 80) == WAIT_TIMEOUT) {
            // Only our own CreateProcess handle, never a PID lookup or process tree.
            TerminateProcess(process_.value, 1);
            WaitForSingleObject(process_.value, 150);
        }
        process_.close();
        pending_.clear();
        outstanding_ = false;
    }

    bool start(const std::wstring& script) {
        stop();
        bundled_=false;
        error_ = "";
        Handle executable, module;
        std::wstring path = script;
        for (auto& c : path) if (c == L'/') c = L'\\';
        const size_t slash = path.rfind(L'\\');
        if (slash == std::wstring::npos ||
            (path.substr(slash + 1) != L"local-solver.mjs" && path.substr(slash + 1) != L"engine-solver.mjs") ||
            !localFile(path, module)) return fail("invalid solver path");
        const std::wstring directory = path.substr(0, slash + 1);
        std::wstring nodeExe=systemNode;
        constexpr wchar_t suffix[]=L"\\poser-local\\src\\";
        constexpr size_t suffixSize=sizeof(suffix)/sizeof(wchar_t)-1;
        if (directory.size()>=suffixSize &&
            _wcsicmp(directory.c_str()+directory.size()-suffixSize,suffix)==0) {
            const auto portable=directory.substr(0,directory.size()-4)+L"runtime\\node.exe";
            if (GetFileAttributesW(portable.c_str())!=INVALID_FILE_ATTRIBUTES) {
                if (!localFile(portable,executable,GENERIC_READ) || !verifiedRuntime(executable.value))
                    return fail("invalid bundled node");
                nodeExe=portable;
                bundled_=true;
            } else {
                const auto error=GetLastError();
                if (error!=ERROR_PATH_NOT_FOUND && error!=ERROR_FILE_NOT_FOUND)
                    return fail("bundled node inaccessible");
            }
        }
        if (!bundled_ && !localFile(nodeExe,executable)) return fail("invalid node path");
        std::wstring command = L"\"" + nodeExe + L"\" \"" + path + L"\"";

        // Minimal, double-NUL terminated environment. No NODE_OPTIONS, NODE_PATH
        // or other options, preload hooks or credentials from the host process.
        wchar_t windows[MAX_PATH];
        UINT len = GetWindowsDirectoryW(windows, MAX_PATH);
        if (!len || len >= MAX_PATH) return fail("windows directory");
        std::wstring environment = std::wstring(L"SystemRoot=") + windows;
        environment.push_back(L'\0');

        SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
        Handle childIn, childOut, childErr, writer, reader;
        if (!CreatePipe(&childIn.value, &writer.value, &sa, 8192) ||
            !SetHandleInformation(writer.value, HANDLE_FLAG_INHERIT, 0) ||
            !CreatePipe(&reader.value, &childOut.value, &sa, 65536) ||
            !SetHandleInformation(reader.value, HANDLE_FLAG_INHERIT, 0))
            return fail("create pipes");
        DWORD mode = PIPE_NOWAIT;
        if (!SetNamedPipeHandleState(writer.value, &mode, nullptr, nullptr))
            return fail("configure stdin");
        childErr.value = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                                     &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (childErr.value == INVALID_HANDLE_VALUE) return fail("open stderr");

        STARTUPINFOEXW si{};
        si.StartupInfo.cb = sizeof(si);
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        si.StartupInfo.hStdInput = childIn.value;
        si.StartupInfo.hStdOutput = childOut.value;
        si.StartupInfo.hStdError = childErr.value;
        HANDLE allowed[] = {childIn.value, childOut.value, childErr.value};
        SIZE_T bytes = 0;
        InitializeProcThreadAttributeList(nullptr, 1, 0, &bytes);
        std::vector<unsigned char> storage(bytes);
        si.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.data());
        if (!bytes || !InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &bytes))
            return fail("initialize handle list");
        PROCESS_INFORMATION pi{};
        BOOL launched = UpdateProcThreadAttribute(si.lpAttributeList, 0,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST, allowed, sizeof(allowed), nullptr, nullptr) &&
            CreateProcessW(nodeExe.c_str(), command.data(), nullptr, nullptr, TRUE,
                CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
                environment.data(), directory.c_str(), &si.StartupInfo, &pi);
        DeleteProcThreadAttributeList(si.lpAttributeList);
        if (!launched) return fail("launch node");
        CloseHandle(pi.hThread);
        process_.value = pi.hProcess;
        input_.value = writer.value;
        output_.value = reader.value;
        writer.value = reader.value = nullptr;
        wake_.value = createTimer();
        return true;
    }

    bool send(const std::string& json) {
        if (!alive()) return fail("solver stopped");
        if (outstanding_) return fail("response pending");
        if (json.empty() || json.size() > 4096 ||
            json.find_first_of("\r\n\0", 0, 3) != std::string::npos)
            return fail("invalid request");
        const std::string line = json + '\n';
        DWORD written = 0;
        if (!WriteFile(input_.value, line.data(), static_cast<DWORD>(line.size()), &written,
                       nullptr) || written != line.size()) {
            stop(); // A partial line cannot safely be retried.
            return fail("write to solver");
        }
        outstanding_ = true;
        error_ = "";
        return true;
    }

    // Also accepts an initial ready message before the first request. A timeout
    // preserves partial input and the outstanding request for a subsequent poll.
    bool receive(std::string& json, unsigned timeoutMs) {
        json.clear();
        if (!output_.value) return fail("solver stopped");
        using Clock = std::chrono::steady_clock;
        const auto deadline = Clock::now() + std::chrono::milliseconds(timeoutMs);
        for (;;) {
            const size_t newline = pending_.find('\n');
            if (newline != std::string::npos) {
                const size_t count = newline && pending_[newline - 1] == '\r' ? newline - 1 : newline;
                if (count > maxLine) return fail("response too long");
                json.assign(pending_, 0, count);
                pending_.erase(0, newline + 1);
                outstanding_ = false;
                error_ = "";
                return true;
            }
            if (pending_.size() > maxLine &&
                !(pending_.size() == maxLine + 1 && pending_.back() == '\r'))
                return fail("response too long");
            DWORD available = 0;
            if (!PeekNamedPipe(output_.value, nullptr, 0, nullptr, &available, nullptr))
                return fail("solver pipe closed");
            if (available) {
                char buffer[4096];
                DWORD received = 0;
                DWORD count = available < sizeof(buffer) ? available : static_cast<DWORD>(sizeof(buffer));
                if (!ReadFile(output_.value, buffer, count, &received, nullptr) || !received)
                    return fail("read from solver");
                pending_.append(buffer, received);
                if (timeoutMs && Clock::now() >= deadline && pending_.find('\n') == std::string::npos)
                    return fail("timeout");
                continue;
            }
            if (!alive()) return fail("solver exited");
            if (Clock::now() >= deadline) return fail("timeout");
            pauseFor(wake_.value, 1, true);
        }
    }
};

} // namespace interaction_local
