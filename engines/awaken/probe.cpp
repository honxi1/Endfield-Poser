// Windows smoke test. No game headers, dialogue configuration or input devices.
#define NOMINMAX
#include "windows_process.h"
#include "solver_protocol.h"
#include <poser/core/engine_connection.h>
#include <algorithm>
#include <cstdio>

using Json = nlohmann::json;
using namespace interaction_local;

static void probe(const wchar_t *path, bool engine) {
  std::atomic<unsigned> epoch{0};
  std::atomic<std::uint64_t> grant{1};
  poser::EngineConnection link(epoch,{4000,500,2});
  Process child;
  std::string version;
  if (!link.connect(child,std::wstring(path),[&](const std::string &line) {
    const auto hello=Json::parse(line);
    version=ValidateSolverHello(hello,engine);
    const auto &caps=hello.at("capabilities");
    if (hello.at("v")!=1 || hello.at("type")!="hello" || hello.at("pair")!="000000" ||
        !caps.is_array() || std::find(caps.begin(),caps.end(),"grab")==caps.end())
      throw std::runtime_error("missing protocol v1 grab capability");
  })) throw std::runtime_error(link.error);

  for (int i=0;i<12;++i) {
    const double t=1.+i/60.;
    const Json tick={{"v",1},{"type","tick"},{"t",t},{"events",Json::array()},
                     {"observer",Json::array({0,.5,2})}};
    if (!link.exchange(child,tick.dump(),1,grant,[&](const std::string &line) {
      const auto pose=ReadSolverReply(line,t);
      if (!pose.at("seq").is_number_unsigned()) throw std::runtime_error("bad frame number");
    })) throw std::runtime_error(link.error);
  }
  link.stop=true;
  child.stop();
  link.complete();
  std::printf("%s: %u verified replies\n",engine ? version.c_str() : "legacy",link.frames.load());
}

int wmain(int argc, wchar_t **argv) {
  if (argc!=3) {
    std::fputs("Usage: probe.exe <path to local-solver.mjs> <path to engine-solver.mjs>\n",stderr);
    return 2;
  }
  try {
    probe(argv[1],false);
    probe(argv[2],true);
    probe(argv[1],false);
  } catch(const std::exception &e) {
    std::fprintf(stderr,"Probe failed: %s\n",e.what());
    return 1;
  }
  return 0;
}
