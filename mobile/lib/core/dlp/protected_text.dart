import 'package:flutter/material.dart';

/// A text widget wrapped in [SelectionContainer.disabled] to prevent
/// selection and copying of sensitive message text via gestures.
///
/// Note: This control provides UI-level selection prevention. It does not
/// prevent extraction via accessibility services, manual retyping, or
/// external physical capture, and is not unbreakable.
class ProtectedText extends StatelessWidget {
  final String text;
  final TextStyle? style;
  final TextAlign? textAlign;
  final TextOverflow? overflow;
  final int? maxLines;
  final bool? softWrap;

  const ProtectedText(
    this.text, {
    super.key,
    this.style,
    this.textAlign,
    this.overflow,
    this.maxLines,
    this.softWrap,
  });

  @override
  Widget build(BuildContext context) {
    return SelectionContainer.disabled(
      child: Text(
        text,
        style: style,
        textAlign: textAlign,
        overflow: overflow,
        maxLines: maxLines,
        softWrap: softWrap,
      ),
    );
  }
}
