import 'dart:convert';
import 'dart:io';

import 'package:drishti_flutter/main.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('The packaged village directory supports real PIN lookups', () {
    final raw =
        jsonDecode(File('assets/villages.json').readAsStringSync()) as List;
    final entries = raw.cast<List<dynamic>>().map(Village.parse).toList();
    final paderu = entries.where((row) => row.matches('531024'));
    expect(paderu.any((row) => row.name(0) == 'Allivara'), isTrue);
    for (final row in entries) {
      for (var language = 0; language < locales.length; language++) {
        expect(row.name(language), isNotEmpty);
        expect(row.mandal(language), isNotEmpty);
      }
    }
  });
  testWidgets('Hindi selection is forwarded to the photo checker',
      (tester) async {
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    MethodCall? received;
    messenger.setMockMethodCallHandler(bridge, (call) async {
      received = call;
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(bridge, null));
    await tester.pumpWidget(const Drishti());
    await tester.tap(find.text('English'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('हिन्दी').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('कैमरा'));
    await tester.pumpAndSettle();
    expect(received?.arguments, {'action': 'camera', 'language': 'hi'});
  });
  test('Village search supports local names, PIN, and missing translations',
      () {
    final row = Village.parse(
        ['Allivara', null, 'Paderu', 'పాడేరు', 'पाडेरु', '531024', null]);
    expect(row.name(1), 'Allivara');
    expect(row.matches('ALLI '), isTrue);
    expect(row.matches('531024'), isTrue);
    expect(row.matches('పాడేరు'), isTrue);
    expect(row.matches('null'), isFalse);
  });
  testWidgets('Camera, gallery and portal route to the embedded module',
      (tester) async {
    final calls = <MethodCall>[];
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(bridge, (call) async {
      calls.add(call);
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(bridge, null));
    await tester.pumpWidget(const Drishti());
    for (final text in [
      'Use camera',
      'Choose photo',
      'Try a sample',
      'Patient & staff portal'
    ]) {
      await tester.ensureVisible(find.text(text));
      await tester.pumpAndSettle();
      await tester.tap(find.text(text));
      await tester.pumpAndSettle();
    }
    expect(calls.map((e) => e.arguments['action']),
        ['camera', 'gallery', 'samples', 'connect']);
  });
  testWidgets('Telugu language and directory are reachable on a narrow display',
      (tester) async {
    tester.view.physicalSize = const Size(720, 1440);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(const Drishti());
    await tester.tap(find.text('English'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('తెలుగు').last);
    await tester.pumpAndSettle();
    expect(find.text('నోటి ఫోటో తనిఖీ'), findsOneWidget);
    await tester.ensureVisible(find.text('గ్రామాల జాబితా'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('గ్రామాల జాబితా'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 600));
    expect(find.byType(TextField), findsOneWidget);
  });
}
