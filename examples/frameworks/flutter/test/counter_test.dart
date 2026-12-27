import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../lib/main.dart' as sample;

void main() {
  testWidgets('widget keys and semantic IDs differ', (tester) async {
    sample.main();
    await tester.pumpAndSettle();

    final keyOnly = find.byKey(const ValueKey('counter.keyOnly'));
    final labelOnly = find.bySemanticsLabel('加一');
    final identified = find.bySemanticsIdentifier('counter.add');
    final iconOnly = find.widgetWithIcon(IconButton, Icons.add_circle_outline);
    expect(keyOnly, findsOneWidget);
    expect(find.bySemanticsIdentifier('counter.keyOnly'), findsNothing);
    expect(labelOnly, findsOneWidget);
    expect(identified, findsOneWidget);
    expect(tester.getSemantics(identified).label, '增加一次');
    expect(tester.getSemantics(iconOnly).label, isEmpty);

    var count = 0;
    for (final button in [keyOnly, labelOnly, identified, iconOnly]) {
      expect(find.text('计数 $count'), findsOneWidget);
      await tester.tap(button);
      await tester.pumpAndSettle();
      count++;
      expect(find.text('计数 $count'), findsOneWidget);
    }
    await tester.tap(find.text('切换文案'));
    await tester.pumpAndSettle();
    expect(tester.getSemantics(identified).label, 'Add once');
    await tester.tap(identified);
    await tester.pumpAndSettle();
    expect(find.text('计数 5'), findsOneWidget);
  });
}
