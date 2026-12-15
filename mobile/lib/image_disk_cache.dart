// Caché en disco de las imágenes de tarjetas (iOS, Android y escritorio).
// En web no hay disco: se usa la versión vacía y las imágenes quedan en memoria.
export 'image_disk_cache_stub.dart' if (dart.library.io) 'image_disk_cache_io.dart';
