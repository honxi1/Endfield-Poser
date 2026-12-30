#pragma once
#include "interaction/desktop_hands.h"
#ifdef _WIN32
#include <windows.h>
#include <cstring>

namespace interaction_local {
// Called on the local solver worker only. Open transient read-only views so a
// terminated producer cannot be kept alive by the consumer. Never wait for it.
inline bool readVision(interaction::desktop::Vision &v) {
  HANDLE mutex=OpenMutexW(SYNCHRONIZE|MUTEX_MODIFY_STATE,FALSE,
                         L"Local\\EndfieldPoser.Desktop.Vision.v1.lock");
  if(!mutex) return false;
  bool ok=false;
  const DWORD lock=WaitForSingleObject(mutex,0);
  if(lock==WAIT_OBJECT_0 || lock==WAIT_ABANDONED) {
    if(lock==WAIT_OBJECT_0) {
      HANDLE map=OpenFileMappingW(FILE_MAP_READ,FALSE,L"Local\\EndfieldPoser.Desktop.Vision.v1");
      if(map) {
        if(auto *bytes=MapViewOfFile(map,FILE_MAP_READ,0,0,sizeof(v))) {
          std::memcpy(&v,bytes,sizeof(v));
          UnmapViewOfFile(bytes);
          ok=v.fresh(GetTickCount64());
        }
        CloseHandle(map);
      }
    }
    ReleaseMutex(mutex);
  }
  CloseHandle(mutex);
  return ok;
}
} // namespace interaction_local
#endif
