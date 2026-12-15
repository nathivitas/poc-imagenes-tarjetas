// Web: sin caché en disco (las imágenes quedan en la memoria de la app).
import 'dart:typed_data';

const bool imageDiskCacheAvailable = false;

Future<Uint8List?> readCachedImage(String imagePath) async => null;

Future<void> writeCachedImage(String imagePath, Uint8List bytes) async {}

Future<int> pruneCachedImages(Set<String> keep) async => 0;

Future<Uint8List?> readPreviousCachedImage(String imagePath) async => null;
