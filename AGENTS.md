# Project architecture
- Android local synchronization uses the Capacitor WiFiDirect plugin with QR network credentials and native permission/radio callbacks; Electron retains the LAN transport, so neither depends on cloud connectivity.
- The compact Windows installer uses electron-builder's custom NSIS page hooks, not copied vendor templates, to preserve upgrade and uninstall handling.
