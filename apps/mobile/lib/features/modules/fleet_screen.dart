import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';
import '../../app.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';

typedef _Row = Map<String, dynamic>;
String _date(DateTime date) => date.toIso8601String().substring(0, 10);
String _label(String kind) => kind == 'MPESA'
    ? 'M-Pesa'
    : kind[0] + kind.substring(1).toLowerCase().replaceAll('_', ' ');
String _money(num amount) => 'KES ${(amount / 100).toStringAsFixed(2)}';

class FleetScreen extends ConsumerStatefulWidget {
  const FleetScreen({super.key, required this.membership});
  final Membership membership;
  @override
  ConsumerState<FleetScreen> createState() => _FleetState();
}

class _FleetState extends ConsumerState<FleetScreen> {
  DateTime month = DateTime.now().toUtc().add(const Duration(hours: 3));
  String get path => '/organizations/${widget.membership.organizationId}/fleet';
  String get period => _date(month).substring(0, 7);
  _Row? dashboard;
  String? error;
  int request = 0;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load([int shift = 0]) async {
    final token = ++request;
    setState(() {
      month = DateTime(month.year, month.month + shift);
      error = null;
      dashboard = null;
    });
    try {
      final data = await ref
          .read(apiProvider)
          .get<_Row>(path, query: {'month': period});
      if (mounted && token == request) setState(() => dashboard = data);
    } catch (e) {
      if (mounted && token == request) {
        setState(() => error = apiErrorMessage(e));
      }
    }
  }

  Future<void> add(_Row car) async {
    final saved = await Navigator.push<bool>(
      context,
      MaterialPageRoute(
        builder: (_) => _Log(
          car: car,
          data: dashboard!,
          path: '$path/${car['id']}/entries',
        ),
      ),
    );
    if (!mounted || saved != true) return;
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(const SnackBar(content: Text('Vehicle log saved')));
    await load();
  }

  @override
  Widget build(BuildContext context) {
    final cars = (dashboard?['vehicles'] as List? ?? []).cast<_Row>();
    final total = cars.fold<int>(0, (s, c) => s + (c['spend'] as int));
    return Scaffold(
      appBar: AppBar(title: const Text('Fleet & vehicle costs')),
      body: SafeArea(
        child: Column(
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                IconButton(
                  tooltip: 'Previous month',
                  onPressed: () => load(-1),
                  icon: const Icon(Icons.chevron_left),
                ),
                Text(
                  MaterialLocalizations.of(context).formatMonthYear(month),
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                IconButton(
                  tooltip: 'Next month',
                  onPressed: () => load(1),
                  icon: const Icon(Icons.chevron_right),
                ),
              ],
            ),
            if (error != null)
              Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  children: [
                    Text(error!),
                    TextButton(
                      onPressed: () => load(),
                      child: const Text('Retry'),
                    ),
                  ],
                ),
              )
            else if (dashboard == null)
              const LinearProgressIndicator()
            else
              Expanded(
                child: RefreshIndicator(
                  onRefresh: () => load(),
                  child: ListView.builder(
                    physics: const AlwaysScrollableScrollPhysics(),
                    padding: const EdgeInsets.all(12),
                    itemCount: cars.length + 1,
                    itemBuilder: (context, i) {
                      if (i == 0) {
                        return Card(
                          color: const Color(0xff093965),
                          child: Padding(
                            padding: const EdgeInsets.all(18),
                            child: Text(
                              cars.isEmpty
                                  ? 'Register vehicles in Fleet on the web to get started.'
                                  : 'Monthly running costs · ${cars.length} vehicles\n${_money(total)}',
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 19,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ),
                        );
                      }
                      final car = cars[i - 1];
                      final alerts = car['alerts'] as List;
                      final distance = car['distance'] as int;
                      final efficiency = car['kmPerLitre'] as num?;
                      return Card(
                        child: ExpansionTile(
                          key: ValueKey('${car['id']}-$period'),
                          title: Text("${car['plate']} · ${car['model']}"),
                          subtitle: Text(
                            [
                              "${car['branch']['name']} · ${_label(car['status'])}",
                              "${_money(car['spend'])} · $distance km",
                              if (alerts.isNotEmpty) '⚠ ${alerts.join(' • ')}',
                            ].join('\n'),
                          ),
                          childrenPadding: const EdgeInsets.all(14),
                          expandedCrossAxisAlignment:
                              CrossAxisAlignment.stretch,
                          children: [
                            Text(
                              "${car['driver'] ?? 'Unassigned'} · ${car['km']} km on odometer",
                            ),
                            if (distance > 0)
                              Text("${_money(car['spend'] / distance)} per km"),
                            if (efficiency != null)
                              Text(
                                '${efficiency.toStringAsFixed(2)} km per litre',
                              ),
                            if (car['budgetMinor'] != null)
                              Text("Budget ${_money(car['budgetMinor'])}"),
                            if (widget.membership.hasPermission(
                                  'expense.create',
                                ) &&
                                car['status'] != 'RETIRED')
                              FilledButton.icon(
                                onPressed: () => add(car),
                                icon: const Icon(Icons.add),
                                label: const Text('Log activity or cost'),
                              ),
                            for (final e
                                in (car['entries'] as List).cast<_Row>())
                              ListTile(
                                contentPadding: EdgeInsets.zero,
                                title: Text(
                                  [
                                    _label(e['kind']),
                                    if (e['expense'] != null)
                                      _money(e['expense']['amountMinor']),
                                    if (e['expense'] != null &&
                                        e['expense']['status'] != 'RECORDED')
                                      e['expense']['status'],
                                  ].join(' · '),
                                ),
                                subtitle: Text(
                                  [
                                    e['date'],
                                    if (e['km'] != null) "${e['km']} km",
                                    e['driver'],
                                    e['reference'],
                                    e['notes'],
                                  ].whereType<String>().join(' · '),
                                ),
                              ),
                          ],
                        ),
                      );
                    },
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _Log extends ConsumerStatefulWidget {
  const _Log({required this.path, required this.car, required this.data});
  final _Row car, data;
  final String path;
  @override
  ConsumerState<_Log> createState() => _LogState();
}

class _LogState extends ConsumerState<_Log> {
  String kind = 'FUEL', method = 'MPESA', last = '', key = '';
  bool busy = false, full = false;
  String? error;
  late String date = widget.data['today'];
  final fields = <String, String>{};
  final form = GlobalKey<FormState>();
  bool get paid => !(widget.data['activity'] as List).contains(kind);
  bool get energy => kind == 'FUEL' || kind == 'CHARGING';
  bool get renewable => ['INSURANCE', 'INSPECTION', 'PERMIT'].contains(kind);
  Widget field(
    String name,
    String label, {
    int? decimals,
    bool mandatory = false,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 14),
    child: TextFormField(
      key: ValueKey('$kind-$name'),
      decoration: InputDecoration(labelText: label),
      keyboardType: decimals == null
          ? TextInputType.text
          : TextInputType.numberWithOptions(decimal: decimals > 0),
      onSaved: (s) {
        if (s != null && s.trim().isNotEmpty) fields[name] = s.trim();
      },
      validator: (s) {
        final value = s?.trim() ?? '';
        if (value.isEmpty) return mandatory ? 'Required' : null;
        if (name == 'reference' && value.length < 2) {
          return 'Use at least two characters';
        }
        if (decimals != null) {
          final parts = value.split('.');
          if (!RegExp(r'^\d+(\.\d+)?$').hasMatch(value) ||
              (parts.length > 1 && parts.last.length > decimals) ||
              double.tryParse(value)?.isFinite != true ||
              double.parse(value) > 99999999 ||
              (decimals > 0 && double.parse(value) <= 0)) {
            return 'Enter a valid value';
          }
        }
        return null;
      },
    ),
  );
  Widget select(
    String title,
    List values,
    String value,
    ValueChanged<String> change,
  ) => Padding(
    padding: const EdgeInsets.only(bottom: 14),
    child: DropdownButtonFormField<String>(
      initialValue: value,
      isExpanded: true,
      decoration: InputDecoration(labelText: title),
      items: [
        for (final item in values)
          DropdownMenuItem<String>(value: item, child: Text(_label(item))),
      ],
      onChanged: (v) {
        if (v != null) setState(() => change(v));
      },
    ),
  );
  Future<void> save() async {
    if (busy || !form.currentState!.validate()) return;
    fields.clear();
    form.currentState!.save();
    final body = <String, dynamic>{
      'kind': kind,
      'date': date,
      if (paid) 'paymentMethod': method,
      if (kind == 'FUEL') 'fullTank': full,
    };
    for (final e in fields.entries) {
      body[e.key] = switch (e.key) {
        'amountMinor' => (double.parse(e.value) * 100).round(),
        'quantityMilli' => (double.parse(e.value) * 1000).round(),
        'km' || 'serviceKm' => int.parse(e.value),
        _ => e.value,
      };
    }
    final current = jsonEncode(body);
    if (current != last) {
      key = const Uuid().v4();
      last = current;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await ref
          .read(apiProvider)
          .post<_Row>(
            widget.path,
            data: body,
            headers: {'Idempotency-Key': key},
          );
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        setState(() {
          busy = false;
          error = apiErrorMessage(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: !busy,
    child: Scaffold(
      appBar: AppBar(title: Text("Log · ${widget.car['plate']}")),
      body: SafeArea(
        child: AbsorbPointer(
          absorbing: busy,
          child: Form(
            key: form,
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(18),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  select('Activity or cost', widget.data['kinds'], kind, (v) {
                    kind = v;
                    full = false;
                    error = null;
                  }),
                  OutlinedButton.icon(
                    icon: const Icon(Icons.calendar_month),
                    label: Text(date),
                    onPressed: () async {
                      final day = await showDatePicker(
                        context: context,
                        initialDate: DateTime.parse(date),
                        firstDate: DateTime(1970),
                        lastDate: DateTime.parse(widget.data['today']),
                      );
                      if (day != null && mounted) {
                        setState(() => date = _date(day));
                      }
                    },
                  ),
                  const SizedBox(height: 16),
                  field(
                    'km',
                    "Odometer in km (now ${widget.car['km']})",
                    decimals: 0,
                    mandatory:
                        energy ||
                        ['SERVICE', 'TRIP', 'ODOMETER'].contains(kind),
                  ),
                  field(
                    'driver',
                    "Driver (default ${widget.car['driver'] ?? 'unassigned'})",
                    mandatory: kind == 'TRIP' && widget.car['driver'] == null,
                  ),
                  if (energy)
                    field(
                      'quantityMilli',
                      kind == 'FUEL' ? 'Litres' : 'kWh',
                      decimals: 3,
                      mandatory: true,
                    ),
                  if (kind == 'FUEL')
                    CheckboxListTile(
                      title: const Text('Filled to full tank'),
                      value: full,
                      onChanged: (v) => setState(() => full = v!),
                    ),
                  if (kind == 'SERVICE')
                    field(
                      'serviceKm',
                      'Next service at km',
                      decimals: 0,
                      mandatory: true,
                    ),
                  if (renewable)
                    field('renewalDate', 'New expiry (YYYY-MM-DD)'),
                  if (paid) ...[
                    field(
                      'amountMinor',
                      'Total paid (KES)',
                      decimals: 2,
                      mandatory: true,
                    ),
                    select(
                      'Paid by',
                      ['MPESA', 'CASH', 'CARD', 'BANK_TRANSFER', 'OTHER'],
                      method,
                      (v) => method = v,
                    ),
                    field(
                      'reference',
                      'Receipt or voucher number',
                      mandatory: true,
                    ),
                    field('vendor', 'Supplier'),
                  ],
                  field(
                    'notes',
                    kind == 'TRIP' ? 'Route and purpose' : 'Notes',
                    mandatory: !paid,
                  ),
                  if (error != null)
                    Text(
                      error!,
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  FilledButton(
                    onPressed: busy ? null : save,
                    child: Text(
                      busy
                          ? 'Saving…'
                          : paid
                          ? 'Save and post to Expenses'
                          : 'Save activity',
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    ),
  );
}
