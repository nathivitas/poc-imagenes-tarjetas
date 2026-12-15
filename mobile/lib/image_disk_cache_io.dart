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

/// Borra los archivos cuyas rutas ya no están en el catálogo. Devuelve cuántos borró.
Future<int> pruneCachedImages(Set<String> keep) async {
  final dir = await _cacheDir();
  if (!await dir.exists()) return 0;
  final keepNames = {for (final p in keep) ?fileNameFor(p)};
  var removed = 0;
  await for (final entity in dir.list()) {
    if (entity is! File) continue;
    final name = entity.uri.pathSegments.last;
    if (keepNames.contains(name)) continue;
    try {
      await entity.delete();
      if (!name.endsWith('.tmp')) removed++;
    } catch (_) {}
  }
  return removed;
}
