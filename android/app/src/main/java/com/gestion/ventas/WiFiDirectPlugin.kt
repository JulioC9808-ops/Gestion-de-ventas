package com.gestion.ventas

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.location.LocationManager
import android.net.wifi.WifiManager
import android.net.wifi.WpsInfo
import android.net.wifi.p2p.WifiP2pConfig
import android.net.wifi.p2p.WifiP2pManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.activity.result.ActivityResult
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import okhttp3.OkHttpClient
import okhttp3.Request
import java.net.ServerSocket
import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit

/** Local, temporary Wi-Fi Direct session. Android keeps control of radio consent. */
@CapacitorPlugin(name = "WiFiDirect", permissions = [
    Permission(alias = "nearby", strings = [Manifest.permission.NEARBY_WIFI_DEVICES]),
    Permission(alias = "location", strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION])
])
class WiFiDirectPlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private var manager: WifiP2pManager? = null
    private var channel: WifiP2pManager.Channel? = null
    @Volatile private var server: ServerSocket? = null
    private var preparingCall: PluginCall? = null
    private var shareCall: PluginCall? = null
    private var receiveCall: PluginCall? = null
    private var request: okhttp3.Call? = null
    private var registered = false
    private var connecting = false
    private var fetching = false
    private var ownedGroup = false
    private var pendingToken = ""
    private var pendingPort = 0
    private var pendingAddress = ""
    private var receiveTimer: Runnable? = null
    private var shareTimer: Runnable? = null

    private fun permissionAlias() = if (Build.VERSION.SDK_INT >= 33) "nearby" else "location"

    private fun prepare(call: PluginCall) {
        if (preparingCall != null || shareCall != null || receiveCall != null || server != null) {
            call.reject("Ya hay una transferencia abierta. Ciérrala antes de iniciar otra.", "BUSY")
            return
        }
        if (!context.packageManager.hasSystemFeature("android.hardware.wifi.direct")) {
            call.reject("Este teléfono no dispone de Wi-Fi Direct.", "UNSUPPORTED")
            return
        }
        preparingCall = call
        if (getPermissionState(permissionAlias()) != PermissionState.GRANTED) {
            requestPermissionForAlias(permissionAlias(), call, "permissionResult")
            return
        }
        continueWithRadio(call)
    }

    @PermissionCallback
    private fun permissionResult(call: PluginCall) {
        if (preparingCall !== call) return
        if (getPermissionState(permissionAlias()) != PermissionState.GRANTED) {
            preparingCall = null
            call.reject("Permite dispositivos cercanos (o ubicación en Android antiguo) para conectar los teléfonos.", "PERMISSION_DENIED")
            return
        }
        continueWithRadio(call)
    }

    private fun continueWithRadio(call: PluginCall) {
        if (preparingCall !== call) return
        try {
            val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            if (!wifi.isWifiEnabled) {
                if (Build.VERSION.SDK_INT >= 29) {
                    startActivityForResult(call, Intent(Settings.Panel.ACTION_WIFI), "wifiResult")
                } else {
                    @Suppress("DEPRECATION")
                    val enabled = wifi.setWifiEnabled(true)
                    if (!enabled) {
                        startActivityForResult(call, Intent(Settings.ACTION_WIFI_SETTINGS), "wifiResult")
                    } else {
                        waitForWifi(call, 0)
                    }
                }
                return
            }
            checkLocation(call)
        } catch (e: Exception) {
            preparingCall = null
            call.reject("No se pudo preparar el Wi-Fi. Comprueba los ajustes del teléfono.", e)
        }
    }

    private fun waitForWifi(call: PluginCall, attempt: Int) {
        if (preparingCall !== call) return
        val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        if (wifi.isWifiEnabled) checkLocation(call)
        else if (attempt < 20) main.postDelayed({ waitForWifi(call, attempt + 1) }, 250)
        else { preparingCall = null; call.reject("El Wi-Fi sigue apagado. Actívalo y vuelve a intentarlo.", "WIFI_OFF") }
    }

    @ActivityCallback
    private fun wifiResult(call: PluginCall, result: ActivityResult) { waitForWifi(call, 0) }

    private fun checkLocation(call: PluginCall) {
        if (preparingCall !== call) return
        if (Build.VERSION.SDK_INT < 33) {
            val location = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
            if (!location.isLocationEnabled) {
                startActivityForResult(call, Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS), "locationResult")
                return
            }
        }
        begin(call)
    }

    @ActivityCallback
    private fun locationResult(call: PluginCall, result: ActivityResult) {
        if (preparingCall !== call) return
        val location = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        if (!location.isLocationEnabled) { preparingCall = null; call.reject("Android necesita la ubicación activada para encontrar dispositivos Wi-Fi Direct.", "LOCATION_OFF") }
        else begin(call)
    }

    private fun begin(call: PluginCall) {
        if (preparingCall !== call) return
        preparingCall = null
        try {
            if (manager == null) {
                manager = context.getSystemService(Context.WIFI_P2P_SERVICE) as? WifiP2pManager
                channel = manager?.initialize(context, Looper.getMainLooper(), null)
            }
            if (manager == null || channel == null) {
                call.reject("Wi-Fi Direct no disponible.", "UNSUPPORTED")
                return
            }
            if (call.methodName == "startShare") beginShare(call) else beginReceive(call)
        } catch (e: Exception) { call.reject("No se pudo iniciar la conexión directa.", e) }
    }

    @PluginMethod
    fun startShare(call: PluginCall) {
        val token = call.getString("token") ?: ""
        val payload = call.getString("payload") ?: ""
        if (!token.matches(Regex("[A-Za-z0-9-]{16,128}")) || payload.isEmpty()) {
            call.reject("Faltan datos válidos para compartir.")
            return
        }
        prepare(call)
    }

    private fun beginShare(call: PluginCall) {
        shareCall = call
        ownedGroup = true
        val timer = Runnable { if (shareCall === call) failShare("No se pudo crear la red directa. Intenta de nuevo.") }
        shareTimer = timer
        main.postDelayed(timer, 30000)
        manager!!.createGroup(channel, object : WifiP2pManager.ActionListener {
            override fun onSuccess() {
                if (shareCall === call) groupReady(call, 0)
                else try { manager?.removeGroup(channel, null) } catch (ignored: Exception) {}
            }
            override fun onFailure(reason: Int) { failShare("No se pudo crear la red directa (código $reason).") }
        })
    }

    private fun groupReady(call: PluginCall, attempt: Int) {
        if (shareCall !== call) return
        manager!!.requestGroupInfo(channel) { group ->
            if (shareCall !== call) return@requestGroupInfo
            if (group == null || group.networkName.isNullOrBlank() || group.passphrase.isNullOrBlank()) {
                if (attempt < 30) main.postDelayed({ groupReady(call, attempt + 1) }, 300)
                else failShare("No se pudieron leer los datos de la red. Intenta de nuevo.")
                return@requestGroupInfo
            }
            try {
                val srv = ServerSocket(0)
                server = srv
                val token = call.getString("token")!!
                val payload = call.getString("payload")!!
                Thread({ serve(srv, token, payload) }, "geven-direct-server").start()
                shareTimer?.let { main.removeCallbacks(it) }
                val expiry = Runnable { stopServer(); removeOwnedGroup() }
                shareTimer = expiry
                main.postDelayed(expiry, 10 * 60 * 1000L)
                val res = JSObject()
                res.put("port", srv.localPort)
                res.put("ssid", group.networkName)
                res.put("pass", group.passphrase)
                res.put("address", group.owner?.deviceAddress ?: "")
                shareCall = null
                call.resolve(res)
            } catch (e: Exception) { failShare("No se pudo abrir el servidor local.") }
        }
    }

    private fun serve(srv: ServerSocket, token: String, payload: String) {
        while (!srv.isClosed && server === srv) {
            try {
                srv.accept().use { socket ->
                    socket.soTimeout = 10000
                    val line = socket.getInputStream().bufferedReader(StandardCharsets.UTF_8).readLine()
                    val valid = line == "GET /sync/$token HTTP/1.1" || line == "GET /sync/$token HTTP/1.0"
                    val body = (if (valid) payload else "Not found").toByteArray(StandardCharsets.UTF_8)
                    val headers = "HTTP/1.1 ${if (valid) "200 OK" else "404 Not Found"}\r\n" +
                        "Content-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\n" +
                        "Content-Length: ${body.size}\r\nConnection: close\r\n\r\n"
                    socket.getOutputStream().apply {
                        write(headers.toByteArray(StandardCharsets.UTF_8)); write(body); flush()
                    }
                }
            } catch (ignored: Exception) { if (srv.isClosed) return }
        }
    }

    @PluginMethod
    fun receiveShare(call: PluginCall) {
        val token = call.getString("token") ?: ""
        val port = call.getInt("port") ?: 0
        if (!token.matches(Regex("[A-Za-z0-9-]{16,128}")) || port !in 1..65535) {
            call.reject("El QR de conexión no es válido.")
            return
        }
        prepare(call)
    }

    private fun beginReceive(call: PluginCall) {
        receiveCall = call
        pendingToken = call.getString("token")!!
        pendingPort = call.getInt("port")!!
        pendingAddress = call.getString("address") ?: ""
        connecting = false
        fetching = false
        val timer = Runnable { if (receiveCall === call) finishReceive(null, "La conexión tardó demasiado. Mantén abierta la pantalla del emisor y vuelve a escanear.") }
        receiveTimer = timer
        main.postDelayed(timer, 90000)
        try {
            val filter = IntentFilter().apply {
                addAction(WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION)
                addAction(WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION)
            }
            ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_EXPORTED)
            registered = true
            val ssid = call.getString("ssid") ?: ""
            val pass = call.getString("pass") ?: ""
            if (Build.VERSION.SDK_INT >= 29 && ssid.isNotEmpty() && pass.length in 8..63) {
                val config = WifiP2pConfig.Builder().setNetworkName(ssid).setPassphrase(pass)
                    .enablePersistentMode(false).build()
                connect(config)
            } else if (pendingAddress.matches(Regex("([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}"))) {
                manager!!.discoverPeers(channel, object : WifiP2pManager.ActionListener {
                    override fun onSuccess() { /* peers broadcast */ }
                    override fun onFailure(reason: Int) { finishReceive(null, "No se pudo buscar al emisor (código $reason).") }
                })
            } else {
                finishReceive(null, "Este QR es antiguo. Genera uno nuevo en el dispositivo emisor.")
            }
        } catch (e: Exception) { finishReceive(null, "No se pudo conectar: ${e.message}") }
    }

    private fun connect(config: WifiP2pConfig) {
        if (connecting || receiveCall == null) return
        connecting = true
        ownedGroup = true
        manager!!.connect(channel, config, object : WifiP2pManager.ActionListener {
            override fun onSuccess() { readConnection() }
            override fun onFailure(reason: Int) { finishReceive(null, "No se pudo conectar al emisor (código $reason). Vuelve a escanear.") }
        })
    }

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (receiveCall == null) return
            try {
                when (intent.action) {
                    WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION -> manager?.requestPeers(channel) { peers ->
                        val peer = peers.deviceList.firstOrNull { it.deviceAddress.equals(pendingAddress, true) }
                        if (peer != null && !connecting) {
                            connect(WifiP2pConfig().apply { deviceAddress = peer.deviceAddress; wps.setup = WpsInfo.PBC })
                        }
                    }
                    WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION -> readConnection()
                }
            } catch (e: Exception) { finishReceive(null, "La conexión se interrumpió.") }
        }
    }

    private fun readConnection() {
        if (receiveCall == null || fetching) return
        manager?.requestConnectionInfo(channel) { info ->
            if (receiveCall == null || fetching || !info.groupFormed) return@requestConnectionInfo
            val host = info.groupOwnerAddress?.hostAddress ?: return@requestConnectionInfo
            fetching = true
            val session = receiveCall
            val url = "http://$host:$pendingPort/sync/$pendingToken"
            Thread({
                try {
                    val client = OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS)
                        .readTimeout(60, TimeUnit.SECONDS).callTimeout(70, TimeUnit.SECONDS).build()
                    val fetch = client.newCall(Request.Builder().url(url).build())
                    request = fetch
                    fetch.execute().use { response ->
                        if (!response.isSuccessful) throw Exception("El emisor rechazó este QR.")
                        val body = response.body?.string() ?: throw Exception("Respuesta vacía.")
                        main.post { if (receiveCall === session) finishReceive(body, null) }
                    }
                } catch (e: Exception) {
                    main.post { if (receiveCall === session) finishReceive(null, "No se pudieron recibir los datos: ${e.message}") }
                }
            }, "geven-direct-receive").start()
        }
    }

    private fun finishReceive(payload: String?, error: String?) {
        val call = receiveCall ?: return
        receiveCall = null
        receiveTimer?.let { main.removeCallbacks(it) }; receiveTimer = null
        request?.cancel(); request = null
        if (registered) { try { context.unregisterReceiver(receiver) } catch (ignored: Exception) {}; registered = false }
        try { manager?.stopPeerDiscovery(channel, null) } catch (ignored: Exception) {}
        removeOwnedGroup()
        connecting = false; fetching = false
        if (error != null) call.reject(error)
        else call.resolve(JSObject().apply { put("payload", payload) })
    }

    private fun failShare(message: String) {
        val call = shareCall
        shareCall = null
        stopServer(); removeOwnedGroup()
        call?.reject(message)
    }

    private fun stopServer() {
        shareTimer?.let { main.removeCallbacks(it) }; shareTimer = null
        try { server?.close() } catch (ignored: Exception) {}
        server = null
    }

    private fun removeOwnedGroup() {
        if (!ownedGroup) return
        ownedGroup = false
        try { manager?.removeGroup(channel, null) } catch (ignored: Exception) {}
    }

    @PluginMethod
    fun stopShare(call: PluginCall) {
        if (preparingCall?.methodName == "startShare") {
            preparingCall?.reject("Transferencia cancelada."); preparingCall = null
        }
        failShare("Transferencia cancelada.")
        call.resolve()
    }

    @PluginMethod
    fun cancelReceive(call: PluginCall) {
        if (preparingCall?.methodName == "receiveShare") {
            preparingCall?.reject("Recepción cancelada."); preparingCall = null
        }
        finishReceive(null, "Recepción cancelada.")
        call.resolve()
    }

    override fun handleOnDestroy() {
        preparingCall?.reject("La aplicación se cerró."); preparingCall = null
        finishReceive(null, "La aplicación se cerró.")
        failShare("La aplicación se cerró.")
        super.handleOnDestroy()
    }
}
