import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';

class SupportRequestsScreen extends ConsumerStatefulWidget {
  const SupportRequestsScreen({super.key, required this.membership});
  final Membership membership;

  @override
  ConsumerState<SupportRequestsScreen> createState() =>
      _SupportRequestsScreenState();
}

class _SupportRequestsScreenState extends ConsumerState<SupportRequestsScreen> {
  static const categories = [
    'SUBSCRIPTION',
    'LOGIN_ACCESS',
    'POS',
    'PAYMENT',
    'RECEIPT',
    'INVENTORY',
    'CUSTOMER',
    'PURCHASE',
    'REPORT',
    'OFFLINE_SYNC',
    'APPOINTMENT',
    'OTHER',
  ];
  final form = GlobalKey<FormState>();
  final title = TextEditingController(), details = TextEditingController();
  String category = 'POS';
  String? error;
  bool sending = false;
  late Future<List<dynamic>> requests;
  String get path =>
      '/organizations/${widget.membership.organizationId}/support/issues';

  @override
  void initState() {
    super.initState();
    requests = ref.read(apiProvider).get<List<dynamic>>(path);
  }

  @override
  void dispose() {
    title.dispose();
    details.dispose();
    super.dispose();
  }

  Future<void> send() async {
    if (sending || !form.currentState!.validate()) return;
    final api = ref.read(apiProvider);
    setState(() {
      sending = true;
      error = null;
    });
    try {
      await api.post<dynamic>(
        path,
        data: {
          'title': title.text.trim(),
          'description': details.text.trim(),
          'category': category,
        },
      );
      if (!mounted) return;
      title.clear();
      details.clear();
      setState(() => requests = api.get<List<dynamic>>(path));
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Request sent to AllShops support.')),
      );
    } catch (cause) {
      if (mounted) setState(() => error = apiErrorMessage(cause));
    } finally {
      if (mounted) setState(() => sending = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Support requests')),
    body: ListView(
      padding: const EdgeInsets.all(20),
      children: [
        Form(
          key: form,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              DropdownButtonFormField<String>(
                initialValue: category,
                decoration: const InputDecoration(labelText: 'Category'),
                items: categories
                    .map(
                      (value) => DropdownMenuItem(
                        value: value,
                        child: Text(value.replaceAll('_', ' ')),
                      ),
                    )
                    .toList(),
                onChanged: sending
                    ? null
                    : (value) => setState(() => category = value ?? category),
              ),
              TextFormField(
                controller: title,
                enabled: !sending,
                maxLength: 200,
                decoration: const InputDecoration(labelText: 'Subject'),
                validator: (value) =>
                    (value?.trim().length ?? 0) < 3 ? 'Enter a subject.' : null,
              ),
              TextFormField(
                controller: details,
                enabled: !sending,
                maxLength: 10000,
                minLines: 3,
                maxLines: 6,
                decoration: const InputDecoration(labelText: 'What happened?'),
                validator: (value) => (value?.trim().length ?? 0) < 5
                    ? 'Describe what happened.'
                    : null,
              ),
              if (error != null)
                Text(
                  error!,
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
              FilledButton(
                onPressed: sending ? null : send,
                child: Text(sending ? 'Sending…' : 'Send support request'),
              ),
            ],
          ),
        ),
        const Divider(height: 32),
        Text(
          'Requests and replies',
          style: Theme.of(context).textTheme.titleLarge,
        ),
        FutureBuilder<List<dynamic>>(
          future: requests,
          builder: (context, snapshot) {
            if (snapshot.hasError) {
              return Column(
                children: [
                  Text(apiErrorMessage(snapshot.error!)),
                  TextButton(
                    onPressed: () => setState(
                      () => requests = ref
                          .read(apiProvider)
                          .get<List<dynamic>>(path),
                    ),
                    child: const Text('Refresh requests'),
                  ),
                ],
              );
            }
            if (!snapshot.hasData) return const LinearProgressIndicator();
            if (snapshot.data!.isEmpty) {
              return const Text('No support requests yet.');
            }
            return Column(
              children: [
                for (final item in snapshot.data!.cast<Map<String, dynamic>>())
                  Card(
                    child: ListTile(
                      title: Text(item['title'].toString()),
                      subtitle: Text(
                        [
                          item['status'].toString().replaceAll('_', ' '),
                          if (item['resolutionNote'] != null)
                            item['resolutionNote'].toString(),
                        ].join('\n'),
                      ),
                    ),
                  ),
              ],
            );
          },
        ),
      ],
    ),
  );
}
