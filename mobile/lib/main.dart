// App Flutter de la PoC (Canales Digitales): mismo catálogo y mismas URLs que la app web.
// - Listener de Firestore: la imagen cambia en vivo, sin polling
// - Imágenes en un almacén privado: el backend entrega una URL firmada que caduca (con App Check)
// - Caché por ruta versionada: en disco en iOS, Android y escritorio (abre sin conexión con las imágenes
//   que ya tenía); en web, en memoria. Las versiones que salen del catálogo se borran
// - App Check (reCAPTCHA Enterprise en web)
//
// Ejecutar:  flutter run -d web-server --web-port 5050 --dart-define-from-file=config.json
// (config.json se genera con `npm run mobile:config` desde la raíz del proyecto)
import 'dart:async';
import 'dart:convert';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_app_check/firebase_app_check.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;

import 'image_disk_cache.dart';

const _cfg = (
  apiKey: String.fromEnvironment('FIREBASE_WEB_API_KEY'),
  appId: String.fromEnvironment('FIREBASE_WEB_APP_ID'),
  projectId: String.fromEnvironment('FIREBASE_PROJECT_ID'),
  senderId: String.fromEnvironment('FIREBASE_MESSAGING_SENDER_ID'),
  authDomain: String.fromEnvironment('FIREBASE_AUTH_DOMAIN'),
  bucket: String.fromEnvironment('STORAGE_BUCKET'),
  appCheckKey: String.fromEnvironment('APP_CHECK_SITE_KEY'),
  backendUrl: String.fromEnvironment('BACKEND_URL', defaultValue: 'http://localhost:3000'),
  // document: un solo documento con el catálogo (1 lectura por apertura) | collection: 1 lectura por producto
  catalogMode: String.fromEnvironment('CATALOG_MODE', defaultValue: 'document'),
  catalogDoc: String.fromEnvironment('CATALOG_DOC', defaultValue: 'catalogView/current'),
  catalogCollection: String.fromEnvironment('CATALOG_COLLECTION', defaultValue: 'cardProducts'),
);

/// Bytes de cada versión de imagen (la ruta versionada es inmutable). Un Future por ruta:
/// si dos widgets piden la misma imagen, se descarga una sola vez.
final _images = <String, Future<Uint8List>>{};

/// Cuántas imágenes se bajaron de la red y cuántas salieron del disco (se muestran en pantalla).
final imageStats = ValueNotifier<({int network, int disk})>((network: 0, disk: 0));

Future<Uint8List> _loadImage(CatalogCard card) => _images.putIfAbsent(card.imagePath, () async {
      final cached = await readCachedImage(card.imagePath);
      if (cached != null) {
        imageStats.value = (network: imageStats.value.network, disk: imageStats.value.disk + 1);
        return cached;
      }
      String? token;
      if (kIsWeb && _cfg.appCheckKey.isNotEmpty) {
        token = await FirebaseAppCheck.instance.getToken().catchError((Object _) => null);
      }
      final q = 'productId=${Uri.encodeQueryComponent(card.id)}&v=${card.imageVersion}';
      final res = await http.get(Uri.parse('${_cfg.backendUrl}/images/url?$q'),
          headers: {'X-Firebase-AppCheck': ?token});
      if (res.statusCode != 200) throw Exception('URL firmada: HTTP ${res.statusCode}');
      final url = (jsonDecode(res.body) as Map<String, dynamic>)['url'] as String;
      final img = await http.get(Uri.parse(url));
      if (img.statusCode != 200) throw Exception('imagen: HTTP ${img.statusCode}');
      await writeCachedImage(card.imagePath, img.bodyBytes);
      imageStats.value = (network: imageStats.value.network + 1, disk: imageStats.value.disk);
      return img.bodyBytes;
    }).catchError((Object e) {
      _images.remove(card.imagePath); // permite reintentar
      throw e;
    });

/// Estado de App Check que muestra la pantalla.
final appCheckStatus = ValueNotifier<String>('—');

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (_cfg.projectId.isEmpty) {
    runApp(const _MissingConfig());
    return;
  }
  // Hoy la app corre en web con la app web registrada. Para iOS/Android se registran
  // sus apps en Firebase (flutterfire configure) y se usan sus propias opciones.
  await Firebase.initializeApp(
    options: FirebaseOptions(
      apiKey: _cfg.apiKey,
      appId: _cfg.appId,
      projectId: _cfg.projectId,
      messagingSenderId: _cfg.senderId,
      authDomain: _cfg.authDomain,
      storageBucket: _cfg.bucket,
    ),
  );

  // App Check antes de usar Firestore: cada lectura lleva el token de la app oficial.
  if (kIsWeb && _cfg.appCheckKey.isNotEmpty) {
    try {
      await FirebaseAppCheck.instance.activate(providerWeb: ReCaptchaEnterpriseProvider(_cfg.appCheckKey));
      appCheckStatus.value = 'verificando…';
      FirebaseAppCheck.instance
          .getToken()
          .then((_) => appCheckStatus.value = 'verificado ✓')
          .catchError((Object e) => appCheckStatus.value = 'sin token');
    } catch (e) {
      appCheckStatus.value = 'error';
    }
  } else {
    appCheckStatus.value = 'desactivado';
  }

  // Catálogo disponible sin conexión (en web viene apagado por defecto)
  FirebaseFirestore.instance.settings = const Settings(persistenceEnabled: true);

  runApp(const TarjetasApp());
}

class TarjetasApp extends StatelessWidget {
  const TarjetasApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Tarjetas · Flutter',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(colorSchemeSeed: const Color(0xFF1F6FEB), useMaterial3: true),
      home: const CatalogScreen(),
    );
  }
}

/// Un producto del catálogo (contrato común con la app web). Viene del mapa `products`
/// del documento único del catálogo.
class CatalogCard {
  CatalogCard.fromMap(this.id, Map<String, dynamic> d)
      : name = d['name'] as String? ?? id,
        status = d['status'] as String? ?? 'active',
        channels = List<String>.from(d['channels'] as List? ?? const []),
        imageVersion = (d['imageVersion'] as num?)?.toInt() ?? 0,
        imagePath = d['imagePath'] as String? ?? '',
        updatedAt = (d['updatedAt'] as Timestamp?)?.toDate();

  final String id, name, status, imagePath;
  final List<String> channels;
  final int imageVersion;
  final DateTime? updatedAt;

  bool sameAs(CatalogCard o) =>
      status == o.status && imageVersion == o.imageVersion && name == o.name && channels.join(',') == o.channels.join(',');
}

class CatalogScreen extends StatefulWidget {
  const CatalogScreen({super.key});

  @override
  State<CatalogScreen> createState() => _CatalogScreenState();
}

class _CatalogScreenState extends State<CatalogScreen> {
  final _cards = <String, CatalogCard>{};
  final _flash = <String>{};
  final _log = <String>[];
  StreamSubscription<void>? _sub;
  String _channel = 'persona';
  bool _fromCache = true;
  bool _first = true;
  int _events = 0;
  String _lastLatency = '—';

  @override
  void initState() {
    super.initState();
    // El "push": una conexión abierta; Firestore envía cada cambio del catálogo.
    // CATALOG_MODE: document = UN documento con todo el catálogo (1 lectura por apertura y por cambio);
    // collection = la colección (1 lectura por producto). En los dos casos se arma el catálogo completo.
    final db = FirebaseFirestore.instance;
    if (_cfg.catalogMode == 'remoteconfig') {
      // El modo Remote Config (escenarios A2 y B) está implementado solo en la app web de la PoC
      WidgetsBinding.instance.addPostFrameCallback((_) =>
          _addLog('CATALOG_MODE=remoteconfig: en Flutter se usa el documento único (Remote Config solo en la app web)'));
    }
    _sub = _cfg.catalogMode == 'collection'
        ? db.collection(_cfg.catalogCollection).snapshots(includeMetadataChanges: true).listen(
            (snap) => _onCatalog(
              snap.docs.isEmpty && snap.metadata.isFromCache ? null : {for (final d in snap.docs) d.id: d.data()},
              snap.metadata.isFromCache,
            ),
            onError: (Object e) => _addLog('error del listener: $e'),
          )
        : db.doc(_cfg.catalogDoc).snapshots(includeMetadataChanges: true).listen(
            (snap) => _onCatalog(
              snap.exists ? Map<String, dynamic>.from(snap.data()?['products'] as Map? ?? const {}) : null,
              snap.metadata.isFromCache,
            ),
            onError: (Object e) => _addLog('error del listener: $e'),
          );
  }

  /// [raw]: productId → datos del producto; null mientras la caché está vacía en la primera apertura.
  Timer? _pruneTimer;
  void _pruneImages() {
    _pruneTimer?.cancel();
    _pruneTimer = Timer(const Duration(seconds: 2), () async {
      final keep = {for (final c in _cards.values) c.imagePath};
      _images.removeWhere((path, _) => !keep.contains(path));
      final removed = await pruneCachedImages(keep);
      if (removed > 0 && mounted) _addLog('caché de imágenes: $removed ${removed == 1 ? 'versión vieja borrada' : 'versiones viejas borradas'} del disco');
    });
  }

  void _onCatalog(Map<String, dynamic>? raw, bool fromCache) {
    final now = DateTime.now();
    setState(() {
      _fromCache = fromCache;
      if (raw == null) return;
      final next = {
        for (final e in raw.entries) e.key: CatalogCard.fromMap(e.key, Map<String, dynamic>.from(e.value as Map)),
      };
      _cards.removeWhere((id, _) => !next.containsKey(id));
      for (final c in next.values) {
        final prev = _cards[c.id];
        if (prev != null && prev.sameAs(c)) continue;
        _cards[c.id] = c;
        if (_first) continue;

        _events++;
        final lag = c.updatedAt == null ? null : now.difference(c.updatedAt!).inMilliseconds;
        if (lag != null) _lastLatency = '$lag ms';
        var what = 'cambió';
        if (prev == null) {
          what = 'nuevo producto';
        } else if (prev.status != c.status) {
          what = c.status == 'retired' ? 'retirado' : 'reactivado';
        } else if (prev.imageVersion != c.imageVersion) {
          what = 'imagen v${prev.imageVersion} → v${c.imageVersion}';
        }
        _addLog('${c.id}: $what${lag == null ? '' : ' · $lag ms'}', setStateToo: false);
        _flash.add(c.id);
        Future.delayed(const Duration(milliseconds: 1200), () {
          if (mounted) setState(() => _flash.remove(c.id));
        });
      }
      // Con un catálogo recién llegado del servidor se borran las versiones viejas (memoria y disco).
      // Con uno de la caché no: podría no conocer la versión nueva.
      if (!fromCache) _pruneImages();
      if (_first) {
        final how = _cfg.catalogMode == 'collection' ? 'colección ${_cfg.catalogCollection}' : '1 documento';
        _addLog('catálogo inicial: ${_cards.length} productos · $how · ${fromCache ? 'caché' : 'servidor'}', setStateToo: false);
        _first = false;
      }
    });
  }

  void _addLog(String msg, {bool setStateToo = true}) {
    final t = TimeOfDay.now().format(context);
    void add() {
      _log.insert(0, '$t  $msg');
      if (_log.length > 30) _log.removeLast();
    }
    setStateToo ? setState(add) : add();
  }

  @override
  void dispose() {
    _sub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final visible = _cards.values
        .where((c) => c.status == 'active' && c.channels.contains(_channel))
        .toList()
      ..sort((a, b) => a.name.compareTo(b.name));
    final scheme = Theme.of(context).colorScheme;

    return Scaffold(
      appBar: AppBar(
        title: const Text('Mis tarjetas'),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: 12),
            child: Chip(
              label: Text(_fromCache ? 'caché / sin conexión' : 'en vivo'),
              backgroundColor: _fromCache ? Colors.amber.shade100 : Colors.green.shade100,
            ),
          ),
        ],
      ),
      body: LayoutBuilder(builder: (context, box) {
        final wide = box.maxWidth > 900;
        final catalog = ListView(
          padding: const EdgeInsets.all(16),
          children: [
            SegmentedButton<String>(
              segments: const [
                ButtonSegment(value: 'persona', label: Text('Persona'), icon: Icon(Icons.person)),
                ButtonSegment(value: 'empresas', label: Text('Empresas'), icon: Icon(Icons.business)),
              ],
              selected: {_channel},
              onSelectionChanged: (s) => setState(() => _channel = s.first),
            ),
            const SizedBox(height: 16),
            if (visible.isEmpty) const Text('No hay tarjetas activas para este canal.'),
            Wrap(
              spacing: 16,
              runSpacing: 16,
              children: [for (final c in visible) _CardTile(card: c, flash: _flash.contains(c.id))],
            ),
          ],
        );
        final panel = _EventPanel(events: _events, latency: _lastLatency, log: _log, scheme: scheme);
        return wide
            ? Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Expanded(child: catalog),
                SizedBox(width: 340, child: panel),
              ])
            : Column(children: [Expanded(child: catalog), SizedBox(height: 260, child: panel)]);
      }),
    );
  }
}

class _CardTile extends StatelessWidget {
  const _CardTile({required this.card, required this.flash});
  final CatalogCard card;
  final bool flash;

  @override
  Widget build(BuildContext context) {
    return AnimatedContainer(
      duration: const Duration(milliseconds: 300),
      width: 300,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: flash ? const Color(0xFF1F6FEB) : Colors.black12, width: flash ? 3 : 1),
        color: Colors.white,
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        AspectRatio(
          aspectRatio: 1.586, // tarjeta ID-1
          // La ruta cambia con cada versión: nunca se muestra una imagen vieja
          // y una versión ya vista no se vuelve a descargar.
          child: AnimatedSwitcher(
            duration: const Duration(milliseconds: 400),
            child: FutureBuilder<Uint8List>(
              key: ValueKey(card.imagePath),
              future: _loadImage(card),
              builder: (_, snap) => snap.hasData
                  ? Image.memory(snap.data!, fit: BoxFit.cover, gaplessPlayback: true)
                  : snap.hasError
                      ? const Center(child: Icon(Icons.broken_image_outlined))
                      : const ColoredBox(color: Color(0xFFE9ECEF)),
            ),
          ),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          child: Row(children: [
            Expanded(child: Text(card.name, style: const TextStyle(fontWeight: FontWeight.w600))),
            Text('v${card.imageVersion}', style: const TextStyle(fontFamily: 'monospace', color: Colors.black54)),
          ]),
        ),
      ]),
    );
  }
}

class _EventPanel extends StatelessWidget {
  const _EventPanel({required this.events, required this.latency, required this.log, required this.scheme});
  final int events;
  final String latency;
  final List<String> log;
  final ColorScheme scheme;

  @override
  Widget build(BuildContext context) {
    Widget stat(String label, Widget value) => Expanded(
          child: Container(
            margin: const EdgeInsets.all(4),
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(color: scheme.surfaceContainerHighest, borderRadius: BorderRadius.circular(8)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(label, style: const TextStyle(fontSize: 12, color: Colors.black54)),
              const SizedBox(height: 2),
              DefaultTextStyle.merge(style: const TextStyle(fontWeight: FontWeight.w600), child: value),
            ]),
          ),
        );
    return Container(
      margin: const EdgeInsets.all(16),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(border: Border.all(color: Colors.black12), borderRadius: BorderRadius.circular(12)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        const Text('EVENTOS', style: TextStyle(fontSize: 12, letterSpacing: 1, color: Colors.black54)),
        Row(children: [stat('Avisos recibidos', Text('$events')), stat('Último aviso', Text(latency))]),
        Row(children: [
          stat('App Check', ValueListenableBuilder(valueListenable: appCheckStatus, builder: (_, v, _) => Text(v))),
          stat('Cliente', const Text('Flutter')),
        ]),
        Row(children: [
          stat(
            imageDiskCacheAvailable ? 'Imágenes: red · disco' : 'Imágenes descargadas',
            ValueListenableBuilder(
              valueListenable: imageStats,
              builder: (_, v, _) => Text(imageDiskCacheAvailable ? '${v.network} · ${v.disk}' : '${v.network}'),
            ),
          ),
        ]),
        const Divider(),
        Expanded(
          child: ListView(
            children: [
              for (final l in log)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  child: Text(l, style: const TextStyle(fontFamily: 'monospace', fontSize: 12)),
                ),
            ],
          ),
        ),
      ]),
    );
  }
}

class _MissingConfig extends StatelessWidget {
  const _MissingConfig();

  @override
  Widget build(BuildContext context) => const MaterialApp(
        home: Scaffold(
          body: Center(
            child: Text('Falta la configuración.\n'
                'Ejecuta "npm run mobile:config" en la raíz y luego:\n'
                'flutter run -d chrome --dart-define-from-file=config.json'),
          ),
        ),
      );
}
