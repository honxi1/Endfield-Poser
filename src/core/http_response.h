#pragma once
#include "nlohmann/json.hpp"
#include <string>

namespace poser {
// Transport-free response; JSON is serialized by the socket thread.
struct HttpResponse {
  int status = 200;
  std::string contentType = "application/json; charset=utf-8";
  nlohmann::json json;
  std::string text;
  bool isJson = true;
  std::string body() const { return isJson ? json.dump() : text; }
};
inline void HttpJson(HttpResponse &response, const nlohmann::json &json, int status = 200) {
  response.status = status;
  response.contentType = "application/json; charset=utf-8";
  response.json = json;
  response.isJson = true;
}
inline void HttpReply(HttpResponse &response, const char *type, const std::string &text) {
  response.contentType = type;
  response.text = text;
  response.isJson = false;
}
}
