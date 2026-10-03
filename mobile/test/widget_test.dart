import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/app/app.dart';

void main() {
  testWidgets('RakshaSetuApp smoke test', (WidgetTester tester) async {
    // Build our app and trigger a frame.
    await tester.pumpWidget(const RakshaSetuApp());

    // Verify that the app widget builds successfully
    expect(find.byType(RakshaSetuApp), findsOneWidget);
  });
}
