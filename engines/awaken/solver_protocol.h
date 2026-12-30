#pragma once
#include <nlohmann/json.hpp>
#include <charconv>
#include <cmath>
#include <stdexcept>
#include <string>

namespace interaction_local {
inline bool SupportedEngine(const std::string &version) {
  constexpr char prefix[]="0.3.0-dev.";
  if(version.compare(0,sizeof(prefix)-1,prefix)!=0) return false;
  const auto *end=version.data()+version.size();
  unsigned build=0;
  const auto parsed=std::from_chars(version.data()+sizeof(prefix)-1,end,build);
  return parsed.ec==std::errc{} && parsed.ptr==end && build>=14;
}

// Protocol v1 has two trusted entry points. Do not treat a version string
// alone as evidence of a supported engine or of a complete skeleton.
inline std::string ValidateSolverHello(const nlohmann::json &hello, bool engine) {
  if(hello.at("source")!="npc-runtime") throw std::runtime_error("invalid local skeleton");
  if(!engine) {
    if(hello.contains("engine")) throw std::runtime_error("expected legacy solver");
    return {};
  }
  const auto version=hello.value("engineVersion",std::string{});
  if(hello.value("engine","")!="AwakenCore" || !SupportedEngine(version))
    throw std::runtime_error("incompatible AwakenCore version");
  return version;
}

inline nlohmann::json ReadSolverReply(const std::string &line, double requested) {
  auto pose=nlohmann::json::parse(line);
  if(pose.at("type")!="pose" || std::fabs(pose.at("t").get<double>()-requested)>.0001)
    throw std::runtime_error("invalid local pose");
  return pose;
}
} // namespace interaction_local
