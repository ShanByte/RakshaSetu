import 'package:flutter/material.dart';

/// Clean branded shield badge used across screens.
class RakshaBrandShield extends StatelessWidget {
  final double size;
  final Color? color;

  const RakshaBrandShield({
    super.key,
    this.size = 72,
    this.color,
  });

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final primaryColor = color ?? theme.colorScheme.primary;

    return Container(
      width: size + 24,
      height: size + 24,
      decoration: BoxDecoration(
        color: primaryColor.withAlpha(25),
        shape: BoxShape.circle,
        border: Border.all(
          color: primaryColor.withAlpha(50),
          width: 2,
        ),
      ),
      child: Center(
        child: Icon(
          Icons.security_rounded,
          size: size,
          color: primaryColor,
        ),
      ),
    );
  }
}
