import 'package:flutter/material.dart';

/// A hardened [TextField] configured to prevent copying, contextual clipboard
/// actions, and IME predictive text learning.
///
/// Security characteristics:
/// - [enableInteractiveSelection] is set to `false` to disable selection handles and gestures.
/// - [contextMenuBuilder] returns an empty widget ([SizedBox.shrink]) to suppress native cut/copy/paste menus.
/// - [enableSuggestions] is `false` to avoid OS suggestion caches.
/// - [autocorrect] is `false` to prevent spellcheckers from caching sensitive words.
/// - [enableIMEPersonalizedLearning] is `false` to instruct IMEs not to record keystrokes into personalized dictionaries.
///
/// Note: These controls are UI-level and advisory measures. They do not claim
/// to be unbreakable against untrusted third-party keyboards, keyloggers, accessibility services,
/// or rooted device memory inspection.
class NoCopyTextField extends StatelessWidget {
  final TextEditingController? controller;
  final FocusNode? focusNode;
  final InputDecoration? decoration;
  final TextStyle? style;
  final TextInputAction? textInputAction;
  final TextInputType? keyboardType;
  final ValueChanged<String>? onChanged;
  final ValueChanged<String>? onSubmitted;
  final int? maxLines;
  final int? minLines;
  final bool autofocus;

  const NoCopyTextField({
    super.key,
    this.controller,
    this.focusNode,
    this.decoration,
    this.style,
    this.textInputAction,
    this.keyboardType,
    this.onChanged,
    this.onSubmitted,
    this.maxLines = 1,
    this.minLines,
    this.autofocus = false,
  });

  @override
  Widget build(BuildContext context) {
    return TextField(
      controller: controller,
      focusNode: focusNode,
      decoration: decoration,
      style: style,
      textInputAction: textInputAction,
      keyboardType: keyboardType,
      onChanged: onChanged,
      onSubmitted: onSubmitted,
      maxLines: maxLines,
      minLines: minLines,
      autofocus: autofocus,
      enableInteractiveSelection: false,
      contextMenuBuilder: (BuildContext context, EditableTextState editableTextState) {
        return const SizedBox.shrink();
      },
      enableSuggestions: false,
      autocorrect: false,
      enableIMEPersonalizedLearning: false,
    );
  }
}
