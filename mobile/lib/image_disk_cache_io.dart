// iOS, Android y escritorio: cada versión de imagen se guarda en un archivo, con la ruta versionada
// del catálogo como nombre (cards/tarjeta-oro/v18-<huella>.png → cards__tarjeta-oro__v18-<huella>.png).
// La ruta es inmutable: si el archivo existe, es esa versión exacta y no hace falta red.
//
// - Carpeta de soporte de la app (no la de caché del sistema): el sistema no la vacía por su cuenta,
//   así la app abre sin conexión con las imágenes que ya tenía. Es privada de la app.
// - Nunca se guarda una URL: solo los bytes, con la ruta (sin firma) como nombre.
// - pruneCachedImages borra las versiones que ya no están en el catálogo.
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';

const bool imageDiskCacheAvailable = true;

/// Carpeta a usar en las pruebas (sin path_provider).
@visibleForTesting
Directory? debugImageCacheDir;

Directory? _dir;

Future<Directory> _cacheDir() async {
  if (debugImageCacheDir != null) return debugImageCacheDir!;
  if (_dir != null) return _dir!;
  final base = await getApplicationSupportDirectory();
  final dir = Directory('${base.path}${Platform.pathSeparator}card-images');
  await dir.create(recursive: true);
  return _dir = dir;
}

final _safePath = RegExp(r'^[A-Za-z0-9._\-/]+$');

/// Nombre de archivo para una ruta del catálogo; null si la ruta no es válida (evita salir de la carpeta).
@visibleForTesting
String? fileNameFor(String imagePath) {
  if (imagePath.isEmpty || !_safePath.hasMatch(imagePath) || imagePath.contains('..')) return null;
  return imagePath.replaceAll('/', '__');
}

Future<File?> _fileFor(String imagePath) async {
  final name = fileNameFor(imagePath);
  if (name == null) return null;
  return File('${(await _cacheDir()).path}${Platform.pathSeparator}$name');
}

Future<Uint8List?> readCachedImage(String imagePath) async {
  try {
    final file = await _fileFor(imagePath);
    if (file == null || !await file.exists()) return null;
    return await file.readAsBytes();
  } catch (_) {
    return null; // una caché dañada no debe impedir mostrar la imagen: se descarga otra vez
  }
}

Future<void> writeCachedImage(String imagePath, Uint8List bytes) async {
  try {
    final file = await _fileFor(imagePath);
    if (file == null) return;
    // Primero a un temporal y luego se renombra: nunca queda un archivo a medio escribir
    final tmp = File('${file.path}.tmp');
    await tmp.writeAsBytes(bytes, flush: true);
    await tmp.rename(file.path);
  } catch (_) {
    // Sin espacio o sin permiso: la imagen se muestra igual, solo no queda guardada
  }
}

/// Otra versión guardada del mismo producto (la más nueva), para mostrar mientras la vigente no se
/// puede descargar. null si no hay ninguna.
Future<Uint8List?> readPreviousCachedImage(String imagePath) async {
  try {
    final name = fileNameFor(imagePath);
    if (name == null) return null;
    final prefix = name.substring(0, name.lastIndexOf('__') + 2);
    final dir = await _cacheDir();
    final versions = <(int, File)>[];
    await for (final e in dir.list()) {
      final n = e.uri.pathSegments.last;
      if (e is! File || n == name || n.endsWith('.tmp') || !n.startsWith(prefix)) continue;
      final v = int.tryParse(RegExp(r'^v(\d+)').firstMatch(n.substring(prefix.length))?.group(1) ?? '');
      versions.add((v ?? 0, e));
    }
    if (versions.isEmpty) return null;
    versions.sort((a, b) => b.$1.compareTo(a.$1));
    return await versions.first.$2.readAsBytes();
  } catch (_) {
    return null;
  }
}

/// Borra los archivos cuyas rutas ya no están en el catálogo. Devuelve cuántos borró.
/// Si la versión vigente de un producto todavía no está en disco (por ejemplo, el backend está caído),
/// se conservan sus versiones anteriores: son lo que se muestra mientras tanto, también al reabrir.
Future<int> pruneCachedImages(Set<String> keep) async {
  final dir = await _cacheDir();
  if (!await dir.exists()) return 0;
  final keepNames = {for (final p in keep) ?fileNameFor(p)};
  final present = {
    await for (final e in dir.list())
      if (e is File) e.uri.pathSegments.last,
  };
  // Prefijo del producto (cards__tarjeta-oro__) de cada versión vigente que falta en disco
  final waiting = {
    for (final n in keepNames)
      if (!present.contains(n)) n.substring(0, n.lastIndexOf('__') + 2),
  };
  var removed = 0;
  await for (final entity in dir.list()) {
    if (entity is! File) continue;
    final name = entity.uri.pathSegments.last;
    if (keepNames.contains(name)) continue;
    if (!name.endsWith('.tmp') && waiting.any(name.startsWith)) continue;
    try {
      await entity.delete();
      if (!name.endsWith('.tmp')) removed++;
    } catch (_) {}
  }
  return removed;
}
