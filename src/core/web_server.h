#pragma once
#include "http_response.h"
#include <string>
using PoseRequestHandler=void (*)(poser::HttpResponse &,const std::string &,const std::string &);
void SetPoseRequestHandler(PoseRequestHandler handler);
void StartWebServer();
void PauseWebServer();
bool WebServerIdle();
const std::string &InteractionPairCode();
void SignalWebServerQuit();
extern const char *g_poserHtml;
