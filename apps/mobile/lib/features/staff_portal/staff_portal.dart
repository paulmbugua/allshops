import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:uuid/uuid.dart';

import '../../app.dart';
import '../../core/api_client.dart';
import '../modules/print_centre.dart';

class MyPayslipsScreen extends ConsumerStatefulWidget {
  const MyPayslipsScreen({super.key, required this.organizationId});
  final String organizationId;
  @override
  ConsumerState<MyPayslipsScreen> createState() => _MyPayslipsState();
}

class _MyPayslipsState extends ConsumerState<MyPayslipsScreen> {
  final selected = <String>{};
  late Future<List<dynamic>> slips;
  String get path => '/organizations/${widget.organizationId}/my-payslips';

  @override
  void initState() {
    super.initState();
    slips = ref.read(apiProvider).get<List<dynamic>>(path);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('My payslips'),
      actions: [
        IconButton(
          tooltip: 'Refresh payslips',
          onPressed: () => setState(() {
            selected.clear();
            slips = ref.read(apiProvider).get<List<dynamic>>(path);
          }),
          icon: const Icon(Icons.refresh),
        ),
      ],
    ),
    body: FutureBuilder<List<dynamic>>(
      future: slips,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snapshot.hasError) {
          return Center(child: Text(apiErrorMessage(snapshot.error!)));
        }
        final rows = snapshot.data ?? [];
        return ListView(
          padding: const EdgeInsets.all(16),
          children: [
            const Text('Select up to 24 months for one printable PDF.'),
            if (rows.isEmpty) const Text('You have no shared payslips yet.'),
            for (final row in rows)
              CheckboxListTile(
                title: Text(
                  DateFormat.yMMMM().format(
                    DateTime.parse('${row['period']}-01'),
                  ),
                ),
                subtitle: Text(
                  '${row['branch']['name']} · ${row['paidAt'] == null ? 'Approved' : 'Paid'}',
                ),
                value: selected.contains(row['period']),
                onChanged:
                    selected.length >= 24 && !selected.contains(row['period'])
                    ? null
                    : (checked) {
                        final month = row['period'] as String;
                        setState(() {
                          if (checked == true) {
                            selected.add(month);
                          } else {
                            selected.remove(month);
                          }
                        });
                      },
              ),
            if (selected.isNotEmpty)
              FilledButton.icon(
                onPressed: () => Navigator.push(
                  context,
                  MaterialPageRoute(
                    builder: (_) => PdfDocumentScreen(
                      api: ref.read(apiProvider),
                      path: '$path/print.pdf',
                      title: selected.length == 1
                          ? 'Payslip-${selected.first}'
                          : 'My monthly payslips',
                      query: {'months': selected.join(',')},
                    ),
                  ),
                ),
                icon: const Icon(Icons.print_outlined),
                label: Text('Open PDF · ${selected.length} selected'),
              ),
          ],
        );
      },
    ),
  );
}

class MyTrainingScreen extends ConsumerStatefulWidget {
  const MyTrainingScreen({super.key, required this.organizationId});
  final String organizationId;
  @override
  ConsumerState<MyTrainingScreen> createState() => _MyTrainingState();
}

class _MyTrainingState extends ConsumerState<MyTrainingScreen> {
  late Future<List<dynamic>> courses;
  String get path => '/organizations/${widget.organizationId}/learning/my';
  @override
  void initState() {
    super.initState();
    courses = ref.read(apiProvider).get<List<dynamic>>(path);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('My training')),
    body: FutureBuilder<List<dynamic>>(
      future: courses,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snapshot.hasError) {
          return Center(child: Text(apiErrorMessage(snapshot.error!)));
        }
        final rows = snapshot.data ?? [];
        return ListView(
          padding: const EdgeInsets.all(12),
          children: [
            if (rows.isEmpty)
              const Center(child: Text('You have no assigned training yet.')),
            for (final row in rows)
              Card(
                child: ListTile(
                  title: Text(row['title'] as String),
                  subtitle: Text(
                    row['completedAt'] == null
                        ? '${(row['readLessons'] as List).length}/${row['lessonCount']} lessons'
                        : 'Completed',
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () async {
                    final api = ref.read(apiProvider);
                    await Navigator.push(
                      context,
                      MaterialPageRoute(
                        builder: (_) =>
                            _CourseScreen(api: api, path: '$path/${row['id']}'),
                      ),
                    );
                    if (mounted) {
                      setState(() => courses = api.get<List<dynamic>>(path));
                    }
                  },
                ),
              ),
          ],
        );
      },
    ),
  );
}

class _CourseScreen extends StatefulWidget {
  const _CourseScreen({required this.api, required this.path});
  final ApiClient api;
  final String path;
  @override
  State<_CourseScreen> createState() => _CourseScreenState();
}

class _CourseScreenState extends State<_CourseScreen> {
  Map<String, dynamic>? course;
  final answers = <int, int>{};
  int lesson = 0;
  bool busy = false;
  String? error, notice, attemptKey;
  List<int>? lastAnswers;

  @override
  void initState() {
    super.initState();
    run(() async {
      course = await widget.api.get<Map<String, dynamic>>(widget.path);
    });
  }

  Future<void> run(Future<void> Function() action) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await action();
    } catch (cause) {
      error = apiErrorMessage(cause);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final data = course;
    final lessons = data?['materials'] as List? ?? [];
    final read = data?['readLessons'] as List? ?? [];
    final quiz = data?['questions'] as List? ?? [];
    final complete = data?['completedAt'] != null;
    return Scaffold(
      appBar: AppBar(title: Text(data?['title'] as String? ?? 'Training')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (busy) const LinearProgressIndicator(),
          if (error != null)
            Text(
              error!,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          if (data != null) ...[
            Text(data['description'] as String),
            if (lessons.isNotEmpty) ...[
              DropdownButton<int>(
                value: lesson,
                isExpanded: true,
                onChanged: busy
                    ? null
                    : (value) {
                        if (value != null) setState(() => lesson = value);
                      },
                items: List.generate(
                  lessons.length,
                  (index) => DropdownMenuItem(
                    value: index,
                    child: Text(
                      '${lessons[index]['title']}${read.contains(index) ? ' (done)' : ''}',
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ),
              ),
              SelectableText(lessons[lesson]['text'] as String),
              if (lessons[lesson]['url'] case final String link)
                OutlinedButton(
                  onPressed: busy
                      ? null
                      : () => run(() async {
                          final uri = Uri.tryParse(link);
                          if (uri == null ||
                              uri.scheme != 'https' ||
                              !await launchUrl(
                                uri,
                                mode: LaunchMode.externalApplication,
                              )) {
                            throw ApiFailure(
                              'Unable to open this material link.',
                            );
                          }
                        }),
                  child: const Text('Open lesson material'),
                ),
              if (!read.contains(lesson))
                FilledButton(
                  onPressed: busy
                      ? null
                      : () => run(() async {
                          final result = await widget.api
                              .post<Map<String, dynamic>>(
                                '${widget.path}/read',
                                data: {'lesson': lesson},
                              );
                          data['readLessons'] = result['readLessons'];
                        }),
                  child: const Text('Mark lesson complete'),
                ),
            ],
            const Divider(),
            if (notice != null) Text(notice!),
            if (complete)
              const ListTile(
                leading: Icon(Icons.verified_outlined),
                title: Text('Training completed'),
              )
            else if (read.length < lessons.length)
              const Text('Complete all lessons to unlock the knowledge check.')
            else ...[
              Text('Knowledge check · ${data['passPercent']}% pass mark'),
              for (var index = 0; index < quiz.length; index++)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: DropdownButtonFormField<int>(
                    key: ValueKey('$index:${answers.isEmpty}'),
                    initialValue: answers[index],
                    isExpanded: true,
                    decoration: InputDecoration(
                      labelText: quiz[index]['prompt'] as String,
                    ),
                    items: List.generate(
                      (quiz[index]['options'] as List).length,
                      (option) => DropdownMenuItem(
                        value: option,
                        child: Text(
                          quiz[index]['options'][option] as String,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ),
                    onChanged: busy
                        ? null
                        : (value) {
                            if (value != null) {
                              setState(() => answers[index] = value);
                            }
                          },
                  ),
                ),
              FilledButton(
                onPressed: busy || answers.length != quiz.length
                    ? null
                    : () => run(() async {
                        final values = List.generate(
                          quiz.length,
                          (index) => answers[index]!,
                        );
                        if (lastAnswers?.join(',') != values.join(',')) {
                          attemptKey = const Uuid().v4();
                        }
                        lastAnswers = values;
                        final score = await widget.api
                            .post<Map<String, dynamic>>(
                              '${widget.path}/attempts',
                              data: {
                                'answers': values,
                                'attemptKey': attemptKey,
                              },
                            );
                        data['completedAt'] = score['completedAt'];
                        notice = score['passed'] == true
                            ? 'Passed with ${score['score']}%.'
                            : 'You scored ${score['score']}%. Review the lessons and try again.';
                        answers.clear();
                        lastAnswers = null;
                      }),
                child: const Text('Submit answers'),
              ),
            ],
          ],
        ],
      ),
    );
  }
}
