import 'package:flutter/material.dart';

void main() => runApp(const MaterialApp(home: CounterPage()));

class CounterPage extends StatefulWidget {
  const CounterPage({super.key});

  @override
  State<CounterPage> createState() => _CounterPageState();
}

class _CounterPageState extends State<CounterPage> {
  int count = 0;
  bool english = false;

  void add() => setState(() => count++);

  @override
  Widget build(BuildContext context) {
    final caption = english ? 'Add once' : '增加一次';
    return Scaffold(
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text('计数 $count', style: Theme.of(context).textTheme.headlineMedium),
            // A Key identifies a Flutter widget. It is deliberately the only mark here.
            IconButton(
              key: const ValueKey('counter.keyOnly'),
              icon: const Icon(Icons.add),
              onPressed: add,
            ),
            Semantics(
              container: true,
              excludeSemantics: true,
              button: true,
              label: '加一',
              onTap: add,
              child: IconButton(icon: const Icon(Icons.plus_one), onPressed: add),
            ),
            Semantics(
              container: true,
              excludeSemantics: true,
              button: true,
              identifier: 'counter.add',
              label: caption,
              onTap: add,
              child: ElevatedButton(onPressed: add, child: Text(caption)),
            ),
            // This icon is the negative control. In a real app, give it an accessible label.
            IconButton(icon: const Icon(Icons.add_circle_outline), onPressed: add),
            TextButton(
              onPressed: () => setState(() => english = !english),
              child: const Text('切换文案'),
            ),
          ],
        ),
      ),
    );
  }
}
