// Pruebas de la caché en disco de imágenes (corren en la VM de Dart, como en iOS y Android).
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:tarjetas_app/image_disk_cache_io.dart';

void main() {
  late Directory dir;
  setUp(() async {
    dir = await Directory.systemTemp.createTemp('card-images-test');
    debugImageCacheDir = dir;
  });
  tearDown(() async {
    debugImageCacheDir = null;
    await dir.delete(recursive: true);
  });

  const v1 = 'cards/tarjeta-oro/v1-0123456789abcdef0123456789abcdef.png';
  const v2 = 'cards/tarjeta-oro/v2-fedcba9876543210fedcba9876543210.webp';
  const other = 'cards/tarjeta-platinum/v7-08a635a13498fa61020b80a953de0586.png';
  final bytes = Uint8List.fromList(List.generate(2048, (i) => i % 256));

  test('sin archivo devuelve null (hay que descargar)', () async {
    expect(await readCachedImage(v1), isNull);
  });

  test('guarda y lee los mismos bytes, con la ruta como nombre y sin URL', () async {
    await writeCachedImage(v1, bytes);
    expect(await readCachedImage(v1), bytes);
    final names = dir.listSync().map((e) => e.uri.pathSegments.last).toList();
    expect(names, ['cards__tarjeta-oro__v1-0123456789abcdef0123456789abcdef.png']);
    expect(names.any((n) => n.contains('http') || n.contains('?')), isFalse);
  });

  test('sobrevive a "cerrar la app": otra lectura encuentra el archivo', () async {
    await writeCachedImage(v1, bytes);
    // Lo que queda en disco es lo que encuentra la próxima apertura
    expect(File('${dir.path}/cards__tarjeta-oro__v1-0123456789abcdef0123456789abcdef.png').existsSync(), isTrue);
    expect((await readCachedImage(v1))!.length, 2048);
  });

  test('borra las versiones que ya no están en el catálogo', () async {
    await writeCachedImage(v1, bytes);
    await writeCachedImage(v2, bytes);
    await writeCachedImage(other, bytes);
    File('${dir.path}/resto.tmp').writeAsBytesSync([1]); // escritura interrumpida
    final removed = await pruneCachedImages({v2, other});
    expect(removed, 1);
    expect(await readCachedImage(v1), isNull);
    expect(await readCachedImage(v2), isNotNull);
    expect(await readCachedImage(other), isNotNull);
    expect(File('${dir.path}/resto.tmp').existsSync(), isFalse);
  });

  test('conserva la versión anterior mientras la nueva no está en disco', () async {
    await writeCachedImage(v1, bytes);
    await writeCachedImage(other, bytes);
    // El catálogo ya dice v2, pero v2 no se pudo descargar (backend caído)
    expect(await pruneCachedImages({v2, other}), 0);
    expect(await readCachedImage(v1), isNotNull);
    // Al reabrir la app sin poder bajar v2, se muestra v1 desde disco
    expect(await readPreviousCachedImage(v2), bytes);
    expect(await readPreviousCachedImage(other), isNull);
    // Cuando v2 llega, la anterior se borra
    await writeCachedImage(v2, bytes);
    expect(await pruneCachedImages({v2, other}), 1);
    expect(await readCachedImage(v1), isNull);
  });

  test('rechaza rutas que saldrían de la carpeta', () async {
    expect(fileNameFor('../../etc/passwd'), isNull);
    expect(fileNameFor('cards/../x.png'), isNull);
    expect(fileNameFor('cards/a b.png'), isNull);
    expect(fileNameFor(''), isNull);
    await writeCachedImage('../fuera.png', bytes);
    expect(File('${dir.parent.path}/fuera.png').existsSync(), isFalse);
    expect(dir.listSync(), isEmpty);
  });
}
