#pragma once
#include "nlohmann/json.hpp"
#include <map>
#include <string>
#include <vector>
#include <cmath>

namespace camera_face {
using Weights=std::map<std::string,float>;
inline Weights Read(const nlohmann::json &j) {
  if(!j.is_object())throw std::runtime_error("face must be an object or null");
  Weights result;
  for(auto it=j.begin();it!=j.end();++it) {
    const auto &key=it.key();
    if(key!="blink_left"&&key!="blink_right"&&key!="mouth_open"&&key!="smile"&&key!="brow_raise")
      throw std::runtime_error("Unknown camera expression");
    if(!it.value().is_number())throw std::runtime_error("Expression must be numeric");
    float value=it.value().get<float>();
    if(!std::isfinite(value)||value<0||value>1)throw std::runtime_error("Expression must be finite and between 0 and 1");
    result[key]=value;
  }
  return result;
}
struct Expression {std::vector<std::string> aliases;float weight;};
inline std::vector<Expression> Map(const Weights &weights) {
  auto value=[&](const char *name){auto it=weights.find(name);return it==weights.end()?0.f:it->second;};
  float left=value("blink_left"),right=value("blink_right"),both=(std::min)(left,right);
  return {{{u8"まばたき"},both},
          {{u8"ウィンク2",u8"ウィンク"},left-both},
          {{u8"ウィンク2右",u8"ウィンク右"},right-both},
          {{u8"あ"},value("mouth_open")},
          {{u8"にっこり",u8"にやり",u8"口角上げ"},value("smile")},
          {{u8"上"},value("brow_raise")}};
}
} // namespace camera_face
