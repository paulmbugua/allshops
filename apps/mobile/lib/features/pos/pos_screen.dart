import 'dart:convert';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:uuid/uuid.dart';
import '../../app.dart';
import '../../core/app_logger.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';
import 'pos_orders_screen.dart';
import 'payment_followup.dart';

bool checkoutDeclined(Object error) =>
    const [400, 403, 404, 422].contains(apiStatusCode(error)) ||
    apiErrorCode(error) == 'GIFT_CARD_DECLINED';

class PosScreen extends ConsumerStatefulWidget {
  const PosScreen({super.key, required this.membership, this.active = true});
  final Membership membership;
  final bool active;
  @override
  ConsumerState<PosScreen> createState() => _PosScreenState();
}

class _PosScreenState extends ConsumerState<PosScreen> {
  final query = TextEditingController();
  final cash = TextEditingController();
  final terminalReference = TextEditingController();
  final productScroll = ScrollController();
  List<PosProduct> products = [];
  final Map<String, CartLine> cart = {};
  bool loading = true;
  bool showProductImages = false;
  bool busy = false;
  bool loadingMoreProducts = false;
  bool hasMoreProducts = true;
  int productPage = 1;
  int productTotal = 0;
  static const productPageSize = 40;
  String tender = 'CASH';
  String bank = 'KCB';
  String? message;
  String? deviceId;
  String? catalogueSnapshotAt;
  RegisterResult? completedPayment;
  String? registerMpesaIntent;
  String? mpesaCartSnapshot;
  Map<String, dynamic> profiles = const {};
  Map<String, dynamic> profile = const {};
  Map<String, dynamic>? get orderWorkflow =>
      profile['workflow'] as Map<String, dynamic>?;
  String? orderAttemptBody, orderAttemptKey;
  List<PosBranch> branches = const [];
  String? selectedBranchId;
  int sequence = 1;
  String get organizationId => widget.membership.organizationId;
  String? get branchId => widget.membership.branchId ?? selectedBranchId;
  int get totalMinor =>
      cart.values.fold(0, (sum, line) => sum + line.totalMinor);
  @override
  void initState() {
    super.initState();
    query.addListener(search);
    productScroll.addListener(_loadMoreProducts);
    Future.microtask(initialize);
  }

  @override
  void didUpdateWidget(covariant PosScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.active && !oldWidget.active) _loadPosProfile();
  }

  @override
  void dispose() {
    query.dispose();
    cash.dispose();
    terminalReference.dispose();
    productScroll.dispose();
    super.dispose();
  }

  Future<void> initialize() async {
    // Category settings are optional for existing offline registers.
    _loadPosProfile();
    await _resolveBranch();
    AppLogger.info(
      'pos',
      'initializing',
      fields: {'hasBranch': branchId != null},
    );
    if (branchId == null) {
      if (mounted) {
        setState(() {
          loading = false;
          message = branches.isEmpty
              ? 'No active branch is available. Ask an owner to create or activate a branch.'
              : 'Choose the branch where this sale will be recorded.';
        });
      }
      return;
    }
    await _initializeBranch();
  }

  Future<void> _loadPosProfile() async {
    try {
      final data = await ref
          .read(apiProvider)
          .get<Map<String, dynamic>>(
            '/organizations/$organizationId/pos/configuration',
          );
      final configured = data['profiles'] as Map<String, dynamic>;
      if (!mounted) return;
      setState(() {
        profiles = configured;
        profile =
            configured[data['businessType']] as Map<String, dynamic>? ??
            const {};
      });
    } catch (_) {
      // Cached catalogue and normal checkout remain available offline.
    }
  }

  Future<void> _placeOrder() async {
    final workflow = orderWorkflow;
    final branch = branchId;
    if (workflow == null || branch == null || cart.isEmpty || busy) return;
    final details = await captureOrderDetails(context, workflow);
    if (details == null || !mounted) return;
    final data = {
      'branchId': branch,
      ...details,
      'items': cart.values
          .map(
            (line) => {
              'productId': line.product.productId,
              'variantId': line.product.variantId,
              'quantity': _quantity(line.quantity),
            },
          )
          .toList(),
    };
    final body = jsonEncode(data);
    if (orderAttemptBody != body) {
      orderAttemptBody = body;
      orderAttemptKey = const Uuid().v4();
    }
    setState(() {
      busy = true;
      message = null;
    });
    try {
      final saved = await ref
          .read(apiProvider)
          .post<Map<String, dynamic>>(
            '/organizations/$organizationId/pos/orders',
            data: data,
            headers: {'Idempotency-Key': orderAttemptKey},
          );
      if (!mounted) return;
      cart.clear();
      cash.clear();
      terminalReference.clear();
      orderAttemptBody = null;
      orderAttemptKey = null;
      message = 'Order ${saved['orderReference']} sent to the queue.';
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(message!),
          action: SnackBarAction(
            label: 'Print ticket',
            onPressed: () => openOrderTicket(context, saved, profiles),
          ),
        ),
      );
    } catch (error) {
      message = apiErrorMessage(error);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _openOrders() async {
    final branch = branchId;
    if (branch == null) return;
    final member = widget.membership;
    await Navigator.push<void>(
      context,
      MaterialPageRoute(
        builder: (_) => PosOrdersScreen(
          api: ref.read(apiProvider),
          organizationId: organizationId,
          branchId: branch,
          profiles: profiles,
          title: orderWorkflow?['board']?.toString() ?? 'Open orders',
          canAdvance: member.hasPermission('sale.hold'),
          canCancel: member.hasPermission('sale.cancel_draft'),
          canPay:
              member.hasPermission('sale.create') &&
              member.hasPermission('payment.record'),
          canReceipt: member.hasPermission('receipt.print'),
        ),
      ),
    );
    if (mounted) await search();
  }

  Future<void> _resolveBranch() async {
    final assignedBranchId = widget.membership.branchId;
    if (assignedBranchId != null) {
      selectedBranchId = assignedBranchId;
      branches = [
        PosBranch(
          id: assignedBranchId,
          name: widget.membership.branchName ?? 'Assigned branch',
          code: '',
        ),
      ];
      return;
    }

    try {
      final rows = await ref
          .read(apiProvider)
          .get<List<dynamic>>('/organizations/$organizationId/pos/branches');
      branches = rows
          .map((row) => PosBranch.fromJson(row as Map<String, dynamic>))
          .toList(growable: false);
      const storage = FlutterSecureStorage();
      final stored = await storage.read(key: 'pos_branch_$organizationId');
      if (branches.any((branch) => branch.id == stored)) {
        selectedBranchId = stored;
      } else if (branches.length == 1) {
        selectedBranchId = branches.first.id;
        await storage.write(
          key: 'pos_branch_$organizationId',
          value: selectedBranchId,
        );
      }
    } catch (error, stackTrace) {
      AppLogger.error(
        'pos',
        'branch_list_failed',
        error,
        stackTrace: stackTrace,
      );
      message =
          'Could not load the available branches. Check your connection and retry.';
    }
  }

  Future<void> _initializeBranch() async {
    await _ensureDevice();
    await search();
    await _bootstrapOffline();
    await _syncCheckoutOutbox();
    await syncPending();
    AppLogger.info('pos', 'initialized');
  }

  Future<void> _selectBranch(String? value) async {
    if (value == null || value == branchId) return;
    if (cart.isNotEmpty) {
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Switch branch?'),
          content: const Text(
            'The current cart belongs to the present branch and will be cleared.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Keep current branch'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: const Text('Switch branch'),
            ),
          ],
        ),
      );
      if (confirmed != true) return;
    }
    const storage = FlutterSecureStorage();
    await storage.write(key: 'pos_branch_$organizationId', value: value);
    if (!mounted) return;
    setState(() {
      selectedBranchId = value;
      deviceId = null;
      catalogueSnapshotAt = null;
      products = [];
      cart.clear();
      loading = true;
      message = 'Opening branch…';
    });
    await _initializeBranch();
    if (mounted) setState(() => message = null);
  }

  Future<void> _ensureDevice() async {
    const storage = FlutterSecureStorage();
    final storedKey = 'device_id_${organizationId}_$branchId';
    final identifierKey = 'device_identifier_${organizationId}_$branchId';
    deviceId = await storage.read(key: storedKey);
    var identifier = await storage.read(key: identifierKey);
    identifier ??= const Uuid().v4();
    await storage.write(key: identifierKey, value: identifier);
    if (deviceId == null) {
      try {
        final row = await ref
            .read(apiProvider)
            .post<Map<String, dynamic>>(
              '/organizations/$organizationId/devices/register',
              data: {
                'branchId': branchId,
                'name': 'AllShops Mobile POS',
                'deviceIdentifier': identifier,
              },
            );
        deviceId = row['id'] as String;
        await storage.write(key: storedKey, value: deviceId);
      } catch (_) {
        /* Online POS remains usable when the plan has no offline entitlement. */
      }
    }
  }

  Future<void> _bootstrapOffline() async {
    if (deviceId == null) return;
    try {
      final data = await ref
          .read(apiProvider)
          .get<Map<String, dynamic>>(
            '/organizations/$organizationId/sync/bootstrap',
            query: {'deviceId': deviceId},
          );
      catalogueSnapshotAt = data['cursor'] as String;
      final flattened = <Map<String, dynamic>>[];
      for (final raw in data['products'] as List<dynamic>) {
        final product = raw as Map<String, dynamic>;
        flattened.add({
          'productId': product['id'],
          'variantId': null,
          'name': product['name'],
          'brandName': product['brand'] is Map
              ? product['brand']['name']
              : null,
          'variantName': null,
          'sku': product['sku'],
          'barcode': product['barcode'],
          'imageUrl': product['imageUrl'],
          'type': product['type'],
          'priceMinor': product['priceMinor'],
          'trackInventory': product['trackInventory'],
          'allowNegativeStock': product['allowNegativeStock'],
          'availableQuantity': _stock(product, null),
        });
        for (final value in product['variants'] as List<dynamic>? ?? []) {
          final variant = value as Map<String, dynamic>;
          flattened.add({
            'productId': product['id'],
            'variantId': variant['id'],
            'name': product['name'],
            'brandName': product['brand'] is Map
                ? product['brand']['name']
                : null,
            'variantName': variant['name'],
            'sku': variant['sku'],
            'barcode': variant['barcode'],
            'imageUrl': product['imageUrl'],
            'type': product['type'],
            'priceMinor': variant['priceMinor'] ?? product['priceMinor'],
            'trackInventory': product['trackInventory'],
            'allowNegativeStock': product['allowNegativeStock'],
            'availableQuantity': _stock(product, variant['id'] as String?),
          });
        }
      }
      await ref
          .read(offlineStoreProvider)
          .replaceProducts(branchId!, flattened, catalogueSnapshotAt!);
    } catch (_) {
      /* Cache is optional until offline is entitled. */
    }
  }

  String _stock(Map<String, dynamic> product, String? variantId) {
    final rows = product['inventoryBalances'] as List<dynamic>? ?? [];
    return rows
        .where((raw) => (raw as Map<String, dynamic>)['variantId'] == variantId)
        .fold<double>(
          0,
          (sum, raw) =>
              sum +
              (double.tryParse(
                    (raw as Map<String, dynamic>)['quantity'].toString(),
                  ) ??
                  0),
        )
        .toString();
  }

  void _loadMoreProducts() {
    if (!productScroll.hasClients ||
        productScroll.position.extentAfter > 320 ||
        loading ||
        loadingMoreProducts ||
        !hasMoreProducts) {
      return;
    }
    search(append: true);
  }

  Future<void> search({bool append = false}) async {
    if (branchId == null) return;
    final requestedPage = append ? productPage + 1 : 1;
    final requestedQuery = query.text;
    if (append) {
      setState(() => loadingMoreProducts = true);
    } else {
      setState(() {
        loading = true;
        hasMoreProducts = true;
      });
    }
    try {
      final data = await ref
          .read(apiProvider)
          .get<Map<String, dynamic>>(
            '/organizations/$organizationId/pos/products',
            query: {
              'branchId': branchId,
              'page': requestedPage,
              'pageSize': productPageSize,
              'search': requestedQuery,
            },
          );
      if (!mounted || requestedQuery != query.text) return;
      final nextProducts = (data['items'] as List<dynamic>)
          .map((row) => PosProduct.fromJson(row as Map<String, dynamic>))
          .toList();
      productTotal = (data['total'] as num?)?.toInt() ?? nextProducts.length;
      productPage = requestedPage;
      hasMoreProducts = requestedPage * productPageSize < productTotal;
      products = append ? [...products, ...nextProducts] : nextProducts;
    } catch (_) {
      if (append) return;
      products =
          (await ref
                  .read(offlineStoreProvider)
                  .products(branchId!, requestedQuery))
              .map(PosProduct.fromJson)
              .toList();
      productPage = 1;
      productTotal = products.length;
      hasMoreProducts = false;
      message = products.isEmpty
          ? 'No offline catalogue is available.'
          : 'Offline catalogue · prices and stock are cached.';
    } finally {
      if (mounted) {
        setState(() {
          loading = false;
          loadingMoreProducts = false;
        });
      }
    }
  }

  void add(PosProduct product) {
    final available = double.tryParse(product.availableQuantity ?? '0') ?? 0;
    if (product.trackInventory &&
        !product.allowNegativeStock &&
        available <= 0) {
      return;
    }
    setState(() {
      final existing = cart[product.key];
      cart[product.key] = existing == null
          ? CartLine(product, 1)
          : existing.copyWith(quantity: existing.quantity + 1);
    });
  }

  Future<void> scan(String rawBarcode) async {
    final barcode = rawBarcode.trim();
    if (barcode.isEmpty || branchId == null) return;
    PosProduct? product;
    var offline = false;
    AppLogger.info('pos', 'barcode_lookup_started');
    try {
      final row = await ref
          .read(apiProvider)
          .get<Map<String, dynamic>?>(
            '/organizations/$organizationId/pos/products/barcode',
            query: {'branchId': branchId, 'barcode': barcode},
          );
      if (row != null) product = PosProduct.fromJson(row);
    } catch (_) {
      offline = true;
      final row = await ref
          .read(offlineStoreProvider)
          .productByBarcode(branchId!, barcode);
      if (row != null) product = PosProduct.fromJson(row);
    }
    if (!mounted) return;
    if (product == null) {
      setState(() => message = 'No product found for barcode $barcode.');
      AppLogger.warning('pos', 'barcode_not_found');
      return;
    }
    final available = double.tryParse(product.availableQuantity ?? '0') ?? 0;
    if (product.trackInventory &&
        !product.allowNegativeStock &&
        available <= 0) {
      setState(() => message = '${product!.name} is out of stock.');
      AppLogger.warning('pos', 'barcode_product_out_of_stock');
      return;
    }
    add(product);
    query.clear();
    setState(() {
      message = offline
          ? '${product!.name} added from the offline catalogue.'
          : '${product!.name} added.';
    });
    AppLogger.info(
      'pos',
      'barcode_product_added',
      fields: {'offline': offline},
    );
  }

  Future<String?> checkout({
    int? splitCash,
    String? giftId,
    String? customerId,
    int discountMinor = 0,
  }) async {
    if (cart.isEmpty || branchId == null) return null;
    final due = totalMinor - discountMinor;
    if (giftId == null && splitCash == null && tender == 'CASH') {
      final enteredMinor = cash.text.trim().isEmpty
          ? due
          : _cashAmount(cash.text);
      if (enteredMinor < due) {
        setState(() {
          message = enteredMinor < 0
              ? 'Enter a valid cash amount before completing the sale.'
              : 'Cash received is KES ${(due - enteredMinor) / 100} short.';
        });
        return message;
      }
    }
    setState(() {
      busy = true;
      message = null;
    });
    AppLogger.info(
      'pos',
      'checkout_started',
      fields: {
        'tender': tender,
        'lineCount': cart.length,
        'totalMinor': totalMinor,
      },
    );
    final payment = giftId != null
        ? {'method': 'OTHER', 'amountMinor': due, 'reference': 'GIFT:$giftId'}
        : tender == 'CASH'
        ? {
            'method': 'CASH',
            'amountMinor': cash.text.trim().isEmpty
                ? due
                : _cashAmount(cash.text),
          }
        : {
            'method': 'CARD',
            'amountMinor': due,
            'reference':
                'LOCAL:$bank:${terminalReference.text.trim().isEmpty ? 'NO-REFERENCE' : terminalReference.text.trim()}',
          };
    var durablySaved = false;
    String? checkoutKey;
    try {
      final connected = !(await Connectivity().checkConnectivity()).contains(
        ConnectivityResult.none,
      );
      if (connected) {
        final idempotencyKey = const Uuid().v4();
        checkoutKey = idempotencyKey;
        final payload = {
          'branchId': branchId,
          if (customerId != null) 'customerId': customerId,
          if (discountMinor > 0)
            'discount': {'type': 'FIXED', 'valueMinor': discountMinor},
          'items': cart.values
              .map(
                (line) => {
                  'productId': line.product.productId,
                  'variantId': line.product.variantId,
                  'quantity': _quantity(line.quantity),
                },
              )
              .toList(),
          'payments': [
            if (splitCash != null) ...[
              {'method': 'CASH', 'amountMinor': splitCash},
              {
                'method': 'CARD',
                'amountMinor': due - splitCash,
                'reference': 'SPLIT:$bank',
              },
            ] else if (due > 0)
              payment,
          ],
        };
        // Cash/card has already been accepted at this point. Persist the exact
        // request before network I/O so an app kill or lost response can never
        // make a paid transaction disappear.
        await ref
            .read(offlineStoreProvider)
            .persistCheckout(idempotencyKey, organizationId, payload);
        durablySaved = true;
        final savedSale = await ref
            .read(apiProvider)
            .post<Map<String, dynamic>>(
              '/organizations/$organizationId/sales/checkout',
              data: payload,
              headers: {'Idempotency-Key': idempotencyKey},
            );
        await ref
            .read(offlineStoreProvider)
            .markCheckout(idempotencyKey, 'SYNCED');
        if (!mounted) return null;
        setState(() {
          cart.clear();
          completedPayment = (sale: savedSale, payer: null, fromCart: true);
          final fiscalStatus = savedSale['fiscalStatus']?.toString();
          message = fiscalStatus == 'ACCEPTED'
              ? 'Sale completed and accepted by KRA eTIMS.'
              : fiscalStatus == 'PENDING' || fiscalStatus == 'RETRY'
              ? 'Sale saved. KRA eTIMS submission is pending.'
              : fiscalStatus == 'REJECTED'
              ? 'Sale saved, but KRA eTIMS needs administrator attention.'
              : 'Sale completed successfully.';
        });
        await search();
        AppLogger.info('pos', 'checkout_synced');
      } else {
        if (giftId != null ||
            splitCash != null ||
            customerId != null ||
            discountMinor > 0) {
          throw ApiFailure(
            'Reconnect before recording a split payment, customer, or discount.',
          );
        }
        await _saveOffline(payment);
      }
    } catch (error, stackTrace) {
      AppLogger.error(
        'pos',
        'checkout_failed',
        error,
        stackTrace: stackTrace,
        fields: {'durablySaved': durablySaved},
      );
      if (durablySaved && checkoutDeclined(error)) {
        await ref
            .read(offlineStoreProvider)
            .markCheckout(
              checkoutKey!,
              'FAILED',
              error: apiErrorMessage(error),
            );
        durablySaved = false;
      }
      if (durablySaved) cart.clear();
      message = durablySaved
          ? 'Payment confirmation is pending. Reconnect and sync before collecting any further payment.'
          : 'Payment was not recorded. ${apiErrorMessage(error)}';
    }
    if (cart.isEmpty) {
      cash.clear();
      terminalReference.clear();
      tender = 'CASH';
      bank = 'KCB';
    }
    if (mounted) setState(() => busy = false);
    return cart.isEmpty ? null : message;
  }

  Future<void> _saleComplete(RegisterResult result) async {
    if (!mounted) return;
    final member = widget.membership;
    await Navigator.push<void>(
      context,
      MaterialPageRoute(
        builder: (_) => SaleCompleteScreen(
          api: ref.read(apiProvider),
          base: '/organizations/$organizationId',
          result: result,
          canPrint: member.hasPermission('receipt.print'),
          canAward: member.hasAllPermissions(['sale.create', 'payment.record']),
        ),
      ),
    );
  }

  Future<void> _openMpesa({
    bool useCart = false,
    String? customerId,
    int discountMinor = 0,
  }) async {
    if (busy || (useCart && (branchId == null || cart.isEmpty))) return;
    final api = ref.read(apiProvider);
    String cartSnapshot() => jsonEncode({
      'branch': branchId,
      'items': {
        for (final entry in cart.entries) entry.key: entry.value.quantity,
      },
    });
    final snapshot = cartSnapshot();
    final result = await Navigator.push<RegisterResult>(
      context,
      MaterialPageRoute(
        builder: (_) => MpesaPaymentScreen(
          api: api,
          base: '/organizations/$organizationId',
          registerIntentId: registerMpesaIntent,
          onRegisterIntent: (id) {
            registerMpesaIntent = id;
            if (id == null || useCart) {
              mpesaCartSnapshot = id == null ? null : snapshot;
            }
          },
          total: useCart ? totalMinor - discountMinor : null,
          checkout: useCart
              ? {
                  'branchId': branchId,
                  if (customerId != null) 'customerId': customerId,
                  if (discountMinor > 0)
                    'discount': {'type': 'FIXED', 'valueMinor': discountMinor},
                  'items': cart.values
                      .map(
                        (line) => {
                          'productId': line.product.productId,
                          'variantId': line.product.variantId,
                          'quantity': _quantity(line.quantity),
                        },
                      )
                      .toList(),
                }
              : null,
        ),
      ),
    );
    if (!mounted || result == null) return;
    final clearCart = result.fromCart && mpesaCartSnapshot == cartSnapshot();
    if (result.fromCart) {
      registerMpesaIntent = null;
      mpesaCartSnapshot = null;
    }
    if (clearCart) {
      setState(() {
        cart.clear();
        cash.clear();
        terminalReference.clear();
      });
      await search();
    }
    await _saleComplete(result);
  }

  Future<void> _reviewCart() async {
    // Check server-side payment state before allowing a second tender.
    if (busy) return;
    final api = ref.read(apiProvider);
    setState(() => busy = true);
    Map<String, dynamic>? status;
    try {
      if (!(await Connectivity().checkConnectivity()).contains(
        ConnectivityResult.none,
      )) {
        status = await api.get<Map<String, dynamic>>(
          '/organizations/$organizationId/pos/mpesa',
        );
      }
    } catch (cause) {
      if (!mounted) return;
      setState(() => message = apiErrorMessage(cause));
      return;
    } finally {
      if (mounted) setState(() => busy = false);
    }
    if (!mounted || cart.isEmpty) return;
    if (status?['active'] != null || registerMpesaIntent != null) {
      await _openMpesa();
      return;
    }
    completedPayment = null;
    final mpesa =
        await showModalBottomSheet<({String? customerId, int discount})>(
          context: context,
          isScrollControlled: true,
          builder: (_) => _CheckoutSheet(
            cart: cart,
            tender: tender,
            bank: bank,
            cash: cash,
            reference: terminalReference,
            busy: busy,
            totalMinor: totalMinor,
            online: status != null,
            canDiscount:
                status != null &&
                widget.membership.hasPermission('sale.discount'),
            loadCards: (customerId) async {
              final rows = await api.get<List<dynamic>>(
                '/organizations/$organizationId/customers/$customerId/gift-cards',
              );
              return rows.cast<Map<String, dynamic>>();
            },
            lookupCustomer:
                status != null &&
                    widget.membership.hasPermission('customer.read')
                ? (search) async {
                    final response = await api.get<Map<String, dynamic>>(
                      '/organizations/$organizationId/customers',
                      query: {
                        'search': search,
                        'isActive': true,
                        'pageSize': 20,
                      },
                    );
                    return (response['items'] as List)
                        .cast<Map<String, dynamic>>();
                  }
                : null,
            onTender: (v) => setState(() => tender = v),
            onBank: (v) => setState(() => bank = v),
            onRemove: (key) => setState(() => cart.remove(key)),
            onCheckout: checkout,
          ),
        );
    if (!mounted) return;
    if (mpesa != null) {
      await _openMpesa(
        useCart: true,
        customerId: mpesa.customerId,
        discountMinor: mpesa.discount,
      );
      return;
    }
    if (completedPayment case final result?) {
      completedPayment = null;
      await _saleComplete(result);
    }
  }

  String _quantity(double value) => value == value.roundToDouble()
      ? value.toInt().toString()
      : value.toString();
  Future<void> _saveOffline(Map<String, dynamic> payment) async {
    if (cart.values.any((line) => line.product.lotControlled)) {
      throw ApiFailure('Reconnect before selling lot-controlled products.');
    }
    if (deviceId == null || catalogueSnapshotAt == null) {
      throw Exception(
        'Offline POS is not enabled for this registered device. Reconnect first.',
      );
    }
    final now = DateTime.now().toUtc().toIso8601String();
    final transactionUuid = const Uuid().v4();
    await ref.read(offlineStoreProvider).persistPaidSale({
      'organizationId': organizationId,
      'payloadVersion': 1,
      'transactionUuid': transactionUuid,
      'deviceId': deviceId,
      'branchId': branchId,
      'localReference': 'MOBILE-$sequence',
      'sequenceNumber': sequence++,
      'clientCreatedAt': now,
      'catalogueSnapshotAt': catalogueSnapshotAt,
      'offlineSessionIssuedAt': catalogueSnapshotAt,
      'appVersion': '0.1.0',
      'items': cart.values
          .map(
            (line) => {
              'productId': line.product.productId,
              'variantId': line.product.variantId,
              'quantity': _quantity(line.quantity),
              'priceSnapshotMinor': line.product.priceMinor,
            },
          )
          .toList(),
      'payments': [
        if (payment['method'] == 'CASH')
          {
            ...payment,
            'amountMinor': totalMinor,
            'tenderedMinor': payment['amountMinor'],
          }
        else
          payment,
      ],
    });
    setState(() {
      cart.clear();
      message =
          'Paid sale saved safely on this device. It will sync automatically.';
    });
  }

  Future<void> syncPending() async {
    await _syncCheckoutOutbox();
    if (deviceId == null) return;
    final rows = await ref
        .read(offlineStoreProvider)
        .pendingSales(deviceId: deviceId);
    AppLogger.info(
      'sync',
      'pending_sales_checked',
      fields: {'count': rows.length},
    );
    if (rows.isEmpty) return;
    try {
      final transactions = rows
          .map(
            (row) =>
                jsonDecode(row['payload'] as String) as Map<String, dynamic>,
          )
          .toList();
      final response = await ref
          .read(apiProvider)
          .post<Map<String, dynamic>>(
            '/organizations/$organizationId/sync/sales',
            data: {'deviceId': deviceId, 'transactions': transactions},
          );
      for (final raw in response['results'] as List<dynamic>) {
        final result = raw as Map<String, dynamic>;
        await ref
            .read(offlineStoreProvider)
            .markResult(
              result['transactionUuid'] as String,
              result['status'] == 'SYNCED'
                  ? 'SYNCED'
                  : result['status'] == 'CONFLICT'
                  ? 'CONFLICT'
                  : 'FAILED_PERMANENT',
              errorCode: result['code'] as String?,
            );
      }
    } catch (error, stackTrace) {
      AppLogger.error(
        'sync',
        'pending_sales_failed',
        error,
        stackTrace: stackTrace,
        fields: {'count': rows.length},
      );
      for (final row in rows) {
        await ref
            .read(offlineStoreProvider)
            .markResult(row['transaction_uuid'] as String, 'FAILED_RETRYABLE');
      }
    }
  }

  Future<void> _syncCheckoutOutbox() async {
    final rows = await ref.read(offlineStoreProvider).pendingCheckouts();
    AppLogger.info(
      'sync',
      'checkout_outbox_checked',
      fields: {'count': rows.length},
    );
    for (final row in rows) {
      final key = row['idempotency_key'] as String;
      final organization = row['organization_id'] as String;
      if (organization != organizationId) continue;
      try {
        await ref
            .read(apiProvider)
            .post<Map<String, dynamic>>(
              '/organizations/$organization/sales/checkout',
              data: jsonDecode(row['payload'] as String),
              headers: {'Idempotency-Key': key},
            );
        await ref.read(offlineStoreProvider).markCheckout(key, 'SYNCED');
      } catch (error) {
        await ref
            .read(offlineStoreProvider)
            .markCheckout(
              key,
              checkoutDeclined(error) ? 'FAILED' : 'RETRYABLE',
              error: apiErrorMessage(error),
            );
      }
    }
  }

  @override
  Widget build(BuildContext context) => SafeArea(
    child: Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(18, 14, 18, 10),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  profile['label']?.toString() ?? 'Point of Sale',
                  style: const TextStyle(
                    fontSize: 28,
                    fontWeight: FontWeight.w900,
                    letterSpacing: -1,
                  ),
                ),
              ),
              IconButton.filledTonal(
                onPressed: () async {
                  final value = await Navigator.push<String>(
                    context,
                    MaterialPageRoute(builder: (_) => const ScannerScreen()),
                  );
                  if (value != null) await scan(value);
                },
                icon: const Icon(Icons.qr_code_scanner_rounded),
              ),
              IconButton.filledTonal(
                tooltip: 'Check pending M-Pesa payment',
                onPressed: busy ? null : () => _openMpesa(),
                icon: const Icon(Icons.phone_android_rounded),
              ),
              IconButton.filledTonal(
                onPressed: syncPending,
                icon: const Icon(Icons.sync_rounded),
              ),
            ],
          ),
        ),
        if (orderWorkflow != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(18, 0, 18, 8),
            child: Wrap(
              spacing: 8,
              runSpacing: 6,
              children: [
                if (widget.membership.hasPermission('sale.read'))
                  OutlinedButton.icon(
                    onPressed: branchId == null || busy ? null : _openOrders,
                    icon: const Icon(Icons.view_list_outlined),
                    label: Text(orderWorkflow!['board'].toString()),
                  ),
                if (widget.membership.hasPermission('sale.hold') &&
                    widget.membership.hasPermission('sale.create'))
                  FilledButton.icon(
                    onPressed: branchId == null || cart.isEmpty || busy
                        ? null
                        : _placeOrder,
                    icon: const Icon(Icons.post_add_rounded),
                    label: const Text('Place order'),
                  ),
              ],
            ),
          ),
        if (widget.membership.branchId == null)
          Padding(
            padding: const EdgeInsets.fromLTRB(18, 0, 18, 10),
            child: Container(
              padding: const EdgeInsets.fromLTRB(14, 8, 8, 8),
              decoration: BoxDecoration(
                color: const Color(0xFFE5F1FC),
                borderRadius: BorderRadius.circular(18),
                border: Border.all(color: const Color(0xFFBDD6EC)),
              ),
              child: Row(
                children: [
                  const Icon(
                    Icons.storefront_rounded,
                    color: Color(0xFF0F6FC6),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      key: ValueKey(selectedBranchId),
                      initialValue: selectedBranchId,
                      isExpanded: true,
                      decoration: const InputDecoration(
                        labelText: 'Selling branch',
                        border: InputBorder.none,
                        isDense: true,
                      ),
                      hint: const Text('Choose a branch'),
                      items: branches
                          .map(
                            (branch) => DropdownMenuItem(
                              value: branch.id,
                              child: Text(
                                branch.code.isEmpty
                                    ? branch.name
                                    : '${branch.name} · ${branch.code}',
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                          )
                          .toList(growable: false),
                      onChanged: loading ? null : _selectBranch,
                    ),
                  ),
                  IconButton(
                    tooltip: 'Reload branches',
                    onPressed: loading
                        ? null
                        : () async {
                            setState(() {
                              loading = true;
                              message = null;
                              branches = const [];
                              selectedBranchId = null;
                            });
                            await initialize();
                          },
                    icon: const Icon(Icons.refresh_rounded),
                  ),
                ],
              ),
            ),
          ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 18),
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  controller: query,
                  decoration: InputDecoration(
                    hintText:
                        profile['search']?.toString() ??
                        'Search or scan barcode',
                    prefixIcon: const Icon(Icons.search_rounded),
                  ),
                ),
              ),
              IconButton(
                tooltip: showProductImages
                    ? 'Use blue product tiles'
                    : 'Show product photos',
                icon: Icon(
                  showProductImages ? Icons.grid_view : Icons.photo_outlined,
                ),
                onPressed: () =>
                    setState(() => showProductImages = !showProductImages),
              ),
            ],
          ),
        ),
        if (profile['shortcuts'] case final List<dynamic> shortcuts)
          SizedBox(
            height: 45,
            child: ListView.separated(
              padding: const EdgeInsets.symmetric(horizontal: 18),
              scrollDirection: Axis.horizontal,
              itemCount: shortcuts.length,
              separatorBuilder: (_, _) => const SizedBox(width: 6),
              itemBuilder: (_, index) {
                final label = shortcuts[index].toString();
                return Center(
                  child: FilterChip(
                    label: Text(label),
                    selected: query.text == label,
                    onSelected: (selected) =>
                        setState(() => query.text = selected ? label : ''),
                  ),
                );
              },
            ),
          ),
        if (message != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(18, 10, 18, 0),
            child: Container(
              width: double.infinity,
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: const Color(0xFFFFF0D0),
                borderRadius: BorderRadius.circular(14),
              ),
              child: Text(
                message!,
                style: const TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          ),
        Expanded(
          child: loading
              ? const Center(child: CircularProgressIndicator())
              : RefreshIndicator(
                  onRefresh: search,
                  child: LayoutBuilder(
                    builder: (context, constraints) {
                      final columns = constraints.maxWidth >= 900
                          ? 6
                          : constraints.maxWidth >= 600
                          ? 4
                          : constraints.maxWidth >= 360
                          ? 3
                          : 2;
                      const spacing = 10.0;
                      final tileWidth =
                          (constraints.maxWidth -
                              36 -
                              spacing * (columns - 1)) /
                          columns;
                      final tileHeight = (tileWidth * 1.18).clamp(142.0, 190.0);
                      return Scrollbar(
                        controller: productScroll,
                        thumbVisibility: true,
                        interactive: true,
                        child: GridView.builder(
                          controller: productScroll,
                          physics: const AlwaysScrollableScrollPhysics(
                            parent: BouncingScrollPhysics(),
                          ),
                          padding: const EdgeInsets.fromLTRB(18, 14, 18, 90),
                          gridDelegate:
                              SliverGridDelegateWithFixedCrossAxisCount(
                                crossAxisCount: columns,
                                mainAxisExtent: showProductImages
                                    ? tileHeight
                                    : (tileWidth * .78).clamp(104.0, 155.0),
                                mainAxisSpacing: spacing,
                                crossAxisSpacing: spacing,
                              ),
                          itemCount:
                              products.length + (loadingMoreProducts ? 1 : 0),
                          itemBuilder: (_, i) {
                            if (i == products.length) {
                              return const Center(
                                child: CircularProgressIndicator(),
                              );
                            }
                            return _ProductTile(
                              product: products[i],
                              accentIndex: i,
                              showImage: showProductImages,
                              onTap: () => add(products[i]),
                            );
                          },
                        ),
                      );
                    },
                  ),
                ),
        ),
        if (cart.isNotEmpty)
          _CartSheet(
            totalMinor: totalMinor,
            count: cart.length,
            onOpen: _reviewCart,
          ),
      ],
    ),
  );
}

class _CartSheet extends StatelessWidget {
  const _CartSheet({
    required this.totalMinor,
    required this.count,
    required this.onOpen,
  });
  final int totalMinor;
  final int count;
  final VoidCallback onOpen;
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.fromLTRB(20, 14, 20, 18),
    decoration: const BoxDecoration(
      color: Color(0xFF173650),
      borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
    ),
    child: Row(
      children: [
        CircleAvatar(
          backgroundColor: const Color(0xFF4C9DE3),
          foregroundColor: Colors.white,
          child: Text(
            '$count',
            style: const TextStyle(fontWeight: FontWeight.w900),
          ),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                'Current order',
                style: TextStyle(color: Color(0xFFC7D7E5), fontSize: 11),
              ),
              Text(
                'KES ${(totalMinor / 100).toStringAsFixed(2)}',
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 20,
                  fontWeight: FontWeight.w900,
                ),
              ),
            ],
          ),
        ),
        ElevatedButton(onPressed: onOpen, child: const Text('Review & pay')),
      ],
    ),
  );
}

class _CheckoutSheet extends StatefulWidget {
  const _CheckoutSheet({
    required this.cart,
    required this.tender,
    required this.bank,
    required this.cash,
    required this.reference,
    required this.busy,
    required this.online,
    required this.canDiscount,
    required this.lookupCustomer,
    required this.loadCards,
    required this.totalMinor,
    required this.onTender,
    required this.onBank,
    required this.onRemove,
    required this.onCheckout,
  });
  final Map<String, CartLine> cart;
  final String tender, bank;
  final TextEditingController cash, reference;
  final bool busy, online;
  final bool canDiscount;
  final Future<List<Map<String, dynamic>>> Function(String)? lookupCustomer;
  final Future<List<Map<String, dynamic>>> Function(String) loadCards;
  final int totalMinor;
  final ValueChanged<String> onTender, onBank, onRemove;
  final Future<String?> Function({
    int? splitCash,
    String? giftId,
    String? customerId,
    int discountMinor,
  })
  onCheckout;

  @override
  State<_CheckoutSheet> createState() => _CheckoutSheetState();
}

class _CheckoutSheetState extends State<_CheckoutSheet> {
  final paymentPanelKey = GlobalKey();
  late String tender;
  late String bank;
  bool processing = false;
  bool split = false;
  String? error;
  final discount = TextEditingController();
  String discountType = 'FIXED';
  Map<String, dynamic>? customer;

  Map<String, CartLine> get cart => widget.cart;
  TextEditingController get cash => widget.cash;
  TextEditingController get reference => widget.reference;
  bool get busy => widget.busy || processing;
  int get subtotalMinor =>
      cart.values.fold(0, (sum, line) => sum + line.totalMinor);
  int get discountMinor {
    if (discount.text.trim().isEmpty) return 0;
    final value = _cashAmount(discount.text);
    if (discountType == 'FIXED' || value < 0) return value;
    return value > 10000 ? -1 : (subtotalMinor * value / 10000).round();
  }

  bool get invalidDiscount =>
      discountMinor < 0 || discountMinor > subtotalMinor;
  int get totalMinor =>
      invalidDiscount ? subtotalMinor : subtotalMinor - discountMinor;

  int? get cashReceivedMinor {
    if (cash.text.trim().isEmpty) return null;
    return _cashAmount(cash.text);
  }

  int get changeMinor => cashReceivedMinor == null
      ? 0
      : (cashReceivedMinor! - totalMinor).clamp(0, 1 << 31);
  int get shortfallMinor => cashReceivedMinor == null
      ? 0
      : (totalMinor - cashReceivedMinor!).clamp(0, 1 << 31);
  bool get invalidTender =>
      invalidDiscount ||
      (split
          ? (cashReceivedMinor ?? 0) <= 0 || cashReceivedMinor! >= totalMinor
          : tender == 'CASH' &&
                (shortfallMinor > 0 || cashReceivedMinor == -1));

  @override
  void initState() {
    super.initState();
    tender = widget.tender;
    bank = widget.bank;
    cash.addListener(_amountChanged);
  }

  @override
  void dispose() {
    cash.removeListener(_amountChanged);
    discount.dispose();
    super.dispose();
  }

  void _amountChanged() {
    if (mounted) setState(() {});
  }

  void onTender(String value) {
    setState(() => tender = value);
    widget.onTender(value);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = paymentPanelKey.currentContext;
      if (target != null) {
        Scrollable.ensureVisible(
          target,
          duration: const Duration(milliseconds: 240),
          curve: Curves.easeOutCubic,
          alignment: .72,
        );
      }
    });
  }

  void onBank(String value) {
    setState(() => bank = value);
    widget.onBank(value);
  }

  void onRemove(String key) {
    widget.onRemove(key);
    setState(() {});
    if (cart.isEmpty) Navigator.pop(context);
  }

  Future<void> payByGiftCard() async {
    final id = customer?['id']?.toString();
    if (id == null || busy || invalidDiscount || totalMinor <= 0) return;
    setState(() {
      processing = true;
      error = null;
    });
    try {
      final cards = await widget.loadCards(id);
      if (!mounted || customer?['id'] != id) return;
      if (cards.isEmpty) {
        setState(() => error = 'This customer has no gift cards.');
        return;
      }
      final chosen = await showDialog<String>(
        context: context,
        builder: (ctx) => SimpleDialog(
          title: Text('Pay ${orderMoney(totalMinor)} by gift card'),
          children: [
            const Padding(
              padding: EdgeInsets.all(16),
              child: Text(
                'Verify the customer. Choose a card covering the full bill.',
              ),
            ),
            for (final card in cards)
              ListTile(
                title: Text(
                  'Card ${card["id"].toString().split("-").last.substring(6)}',
                ),
                subtitle: Text(
                  '${orderMoney(card["balanceMinor"] as int)} available',
                ),
                enabled: (card['balanceMinor'] as int) >= totalMinor,
                onTap: () => Navigator.pop(ctx, card['id'] as String),
              ),
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Cancel'),
            ),
          ],
        ),
      );
      if (chosen == null || !mounted || customer?['id'] != id) return;
      final failure = await widget.onCheckout(
        giftId: chosen,
        customerId: id,
        discountMinor: discountMinor,
      );
      if (!mounted) return;
      if (cart.isEmpty) {
        Navigator.pop(context);
        return;
      }
      setState(() => error = failure);
    } catch (e) {
      if (mounted) setState(() => error = apiErrorMessage(e));
    } finally {
      if (mounted) setState(() => processing = false);
    }
  }

  Future<void> onCheckout() async {
    if (busy || invalidTender) return;
    setState(() {
      processing = true;
      error = null;
    });
    final failure = await widget.onCheckout(
      splitCash: split ? cashReceivedMinor : null,
      customerId: customer?['id']?.toString(),
      discountMinor: discountMinor,
    );
    if (!mounted) return;
    setState(() {
      processing = false;
      error = failure;
    });
    if (cart.isEmpty) Navigator.pop(context);
  }

  @override
  Widget build(BuildContext context) => SafeArea(
    child: Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        18,
        20,
        MediaQuery.viewInsetsOf(context).bottom + 20,
      ),
      child: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Center(
              child: SizedBox(width: 44, child: Divider(thickness: 4)),
            ),
            const Text(
              'Review order',
              style: TextStyle(fontSize: 26, fontWeight: FontWeight.w900),
            ),
            const SizedBox(height: 12),
            ...cart.entries.map(
              (entry) => ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(
                  entry.value.product.name,
                  style: const TextStyle(fontWeight: FontWeight.w800),
                ),
                subtitle: Text('Qty ${entry.value.quantity}'),
                trailing: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      'KES ${(entry.value.totalMinor / 100).toStringAsFixed(2)}',
                      style: const TextStyle(fontWeight: FontWeight.w900),
                    ),
                    IconButton(
                      onPressed: () => onRemove(entry.key),
                      icon: const Icon(Icons.close_rounded),
                    ),
                  ],
                ),
              ),
            ),
            const Divider(),
            Row(
              children: [
                const Text(
                  'Total',
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
                ),
                const Spacer(),
                Text(
                  'KES ${(totalMinor / 100).toStringAsFixed(2)}',
                  style: const TextStyle(
                    fontSize: 25,
                    fontWeight: FontWeight.w900,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 18),
            if (widget.lookupCustomer != null)
              OutlinedButton.icon(
                onPressed: busy
                    ? null
                    : () async {
                        final selected = await showDialog<Map<String, dynamic>>(
                          context: context,
                          builder: (_) => _CheckoutCustomerPicker(
                            lookup: widget.lookupCustomer!,
                          ),
                        );
                        if (mounted && selected != null) {
                          setState(
                            () => customer = selected.isEmpty ? null : selected,
                          );
                        }
                      },
                icon: const Icon(Icons.person_outline),
                label: Text(
                  customer?['name']?.toString() ?? 'Walk-in customer',
                ),
              ),
            if (widget.canDiscount)
              Row(
                children: [
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      initialValue: discountType,
                      decoration: const InputDecoration(
                        labelText: 'Discount type',
                      ),
                      items: const [
                        DropdownMenuItem(value: 'FIXED', child: Text('KES')),
                        DropdownMenuItem(value: 'PERCENTAGE', child: Text('%')),
                      ],
                      onChanged: busy
                          ? null
                          : (value) =>
                                setState(() => discountType = value ?? 'FIXED'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: TextField(
                      controller: discount,
                      enabled: !busy,
                      keyboardType: const TextInputType.numberWithOptions(
                        decimal: true,
                      ),
                      decoration: const InputDecoration(labelText: 'Discount'),
                      onChanged: (_) => setState(() {}),
                    ),
                  ),
                ],
              ),
            if (invalidDiscount)
              const Text('Enter a discount within the ticket total.'),
            SegmentedButton<String>(
              segments: const [
                ButtonSegment(
                  value: 'CASH',
                  icon: Icon(Icons.payments_outlined),
                  label: Text('Cash'),
                ),
                ButtonSegment(
                  value: 'LOCAL_CARD',
                  icon: Icon(Icons.credit_card_rounded),
                  label: Text('Local card'),
                ),
              ],
              selected: {tender},
              onSelectionChanged: busy || split
                  ? null
                  : (v) => onTender(v.first),
            ),
            if (widget.online)
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Split cash and card'),
                value: split,
                onChanged: busy
                    ? null
                    : (value) => setState(() {
                        split = value;
                        cash.clear();
                      }),
              ),
            const SizedBox(height: 14),
            if (split) ...[
              TextField(
                controller: cash,
                enabled: !busy,
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                decoration: const InputDecoration(
                  labelText: 'Cash portion (KES)',
                ),
              ),
              const SizedBox(height: 8),
              Text(
                'Card portion: ${orderMoney((totalMinor - (cashReceivedMinor ?? 0)).clamp(0, totalMinor))}',
                style: Theme.of(context).textTheme.titleLarge,
              ),
            ] else
              AnimatedSwitcher(
                duration: const Duration(milliseconds: 180),
                child: Container(
                  key: paymentPanelKey,
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: const Color(0xFFF1F5F9),
                    borderRadius: BorderRadius.circular(18),
                    border: Border.all(color: const Color(0xFFD5DFE8)),
                  ),
                  child: tender == 'CASH'
                      ? Column(
                          key: const ValueKey('cash-panel'),
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            TextField(
                              controller: cash,
                              autofocus: true,
                              keyboardType:
                                  const TextInputType.numberWithOptions(
                                    decimal: true,
                                  ),
                              decoration: const InputDecoration(
                                labelText: 'Cash received (KES)',
                                prefixText: 'KES ',
                              ),
                            ),
                            const SizedBox(height: 10),
                            Wrap(
                              spacing: 7,
                              runSpacing: 7,
                              children: _quickCashAmounts(totalMinor)
                                  .map(
                                    (amount) => ActionChip(
                                      label: Text(
                                        amount == totalMinor
                                            ? 'Exact'
                                            : 'KES ${amount / 100}',
                                      ),
                                      onPressed: () {
                                        cash.text = (amount / 100)
                                            .toStringAsFixed(
                                              amount % 100 == 0 ? 0 : 2,
                                            );
                                        cash.selection =
                                            TextSelection.collapsed(
                                              offset: cash.text.length,
                                            );
                                      },
                                    ),
                                  )
                                  .toList(),
                            ),
                            const SizedBox(height: 10),
                            _CashResult(
                              receivedMinor: cashReceivedMinor,
                              totalMinor: totalMinor,
                              changeMinor: changeMinor,
                              shortfallMinor: shortfallMinor,
                            ),
                          ],
                        )
                      : Column(
                          key: const ValueKey('card-panel'),
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            DropdownButtonFormField<String>(
                              initialValue: bank,
                              items:
                                  const [
                                        'KCB',
                                        'Equity Bank',
                                        'Co-operative Bank',
                                        'NCBA',
                                        'Absa Kenya',
                                        'Stanbic Bank',
                                        'I&M Bank',
                                        'Mobile money / bank terminal',
                                        'Other local terminal',
                                      ]
                                      .map(
                                        (v) => DropdownMenuItem(
                                          value: v,
                                          child: Text(v),
                                        ),
                                      )
                                      .toList(),
                              onChanged: (v) => onBank(v!),
                              decoration: const InputDecoration(
                                labelText: 'Acquiring bank / terminal',
                              ),
                            ),
                            const SizedBox(height: 12),
                            TextField(
                              controller: reference,
                              decoration: const InputDecoration(
                                labelText: 'Terminal reference (optional)',
                              ),
                            ),
                            const SizedBox(height: 9),
                            Text(
                              'Record exactly KES ${(totalMinor / 100).toStringAsFixed(2)} after the payment terminal approves the transaction.',
                              style: const TextStyle(
                                color: Color(0xFF52697E),
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ],
                        ),
                ),
              ),
            const SizedBox(height: 18),
            if (error != null)
              Text(
                error!,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            if (widget.online && customer != null && !split)
              OutlinedButton.icon(
                onPressed: busy || invalidDiscount || totalMinor <= 0
                    ? null
                    : payByGiftCard,
                icon: const Icon(Icons.card_giftcard),
                label: const Text('Pay with gift card'),
              ),
            if (widget.online)
              OutlinedButton.icon(
                onPressed: busy || invalidDiscount || totalMinor == 0
                    ? null
                    : () => Navigator.pop(context, (
                        customerId: customer?['id']?.toString(),
                        discount: discountMinor,
                      )),
                icon: const Icon(Icons.phone_android_rounded),
                label: const Text('Pay with M-Pesa'),
              ),
            ElevatedButton(
              onPressed: busy || invalidTender ? null : onCheckout,
              child: Text(
                busy
                    ? 'Processing…'
                    : split
                    ? 'Complete split payment'
                    : tender == 'CASH'
                    ? 'Complete cash sale'
                    : 'Record local card sale',
              ),
            ),
          ],
        ),
      ),
    ),
  );
}

class _CheckoutCustomerPicker extends StatefulWidget {
  const _CheckoutCustomerPicker({required this.lookup});
  final Future<List<Map<String, dynamic>>> Function(String) lookup;
  @override
  State<_CheckoutCustomerPicker> createState() =>
      _CheckoutCustomerPickerState();
}

class _CheckoutCustomerPickerState extends State<_CheckoutCustomerPicker> {
  late Future<List<Map<String, dynamic>>> rows = widget.lookup('');
  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Choose customer'),
    content: SizedBox(
      width: 360,
      height: 360,
      child: Column(
        children: [
          TextField(
            textInputAction: TextInputAction.search,
            onSubmitted: (text) =>
                setState(() => rows = widget.lookup(text.trim())),
            decoration: const InputDecoration(
              labelText: 'Search name or phone',
              helperText: 'Submit to search',
            ),
          ),
          Expanded(
            child: FutureBuilder<List<Map<String, dynamic>>>(
              future: rows,
              builder: (context, snapshot) {
                if (snapshot.hasError) {
                  return Center(child: Text(apiErrorMessage(snapshot.error!)));
                }
                if (snapshot.connectionState != ConnectionState.done) {
                  return const Center(child: CircularProgressIndicator());
                }
                final customers = snapshot.data ?? const [];
                if (customers.isEmpty) {
                  return const Center(child: Text('No matching customers.'));
                }
                return ListView(
                  children: [
                    for (final customer in customers)
                      ListTile(
                        title: Text(customer['name'].toString()),
                        onTap: () => Navigator.pop(context, customer),
                      ),
                  ],
                );
              },
            ),
          ),
        ],
      ),
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context, <String, dynamic>{}),
        child: const Text('Walk-in customer'),
      ),
    ],
  );
}

int _cashAmount(String text) {
  final value = double.tryParse(text.trim());
  if (value == null || !value.isFinite || value < 0 || value > 21474836.47) {
    return -1;
  }
  return (value * 100).round();
}

List<int> _quickCashAmounts(int totalMinor) {
  int roundUp(int stepMinor) =>
      ((totalMinor + stepMinor - 1) ~/ stepMinor) * stepMinor;
  return <int>{
    totalMinor,
    roundUp(500),
    roundUp(1000),
    roundUp(5000),
    roundUp(10000),
  }.where((amount) => amount > 0).take(4).toList(growable: false);
}

class _CashResult extends StatelessWidget {
  const _CashResult({
    required this.receivedMinor,
    required this.totalMinor,
    required this.changeMinor,
    required this.shortfallMinor,
  });

  final int? receivedMinor;
  final int totalMinor;
  final int changeMinor;
  final int shortfallMinor;

  @override
  Widget build(BuildContext context) {
    final invalid = receivedMinor == -1;
    final ready = receivedMinor != null && !invalid && shortfallMinor == 0;
    final color = invalid || shortfallMinor > 0
        ? const Color(0xFFB44736)
        : const Color(0xFF16705A);
    final label = invalid
        ? 'Enter a valid amount'
        : receivedMinor == null
        ? 'Enter cash received to calculate change'
        : shortfallMinor > 0
        ? 'Short by KES ${(shortfallMinor / 100).toStringAsFixed(2)}'
        : 'Change due KES ${(changeMinor / 100).toStringAsFixed(2)}';
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: color.withValues(alpha: .1),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Row(
        children: [
          Icon(
            ready ? Icons.check_circle_outline : Icons.calculate_outlined,
            color: color,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              label,
              style: TextStyle(
                color: color,
                fontWeight: FontWeight.w900,
                fontSize: 18,
              ),
            ),
          ),
          if (receivedMinor != null && !invalid)
            Text(
              'Total ${(totalMinor / 100).toStringAsFixed(2)}',
              style: const TextStyle(fontSize: 10, color: Colors.blueGrey),
            ),
        ],
      ),
    );
  }
}

class _ProductTile extends StatelessWidget {
  const _ProductTile({
    required this.product,
    required this.accentIndex,
    required this.showImage,
    required this.onTap,
  });

  final PosProduct product;
  final int accentIndex;
  final bool showImage;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final outOfStock =
        product.trackInventory &&
        !product.allowNegativeStock &&
        (double.tryParse(product.availableQuantity ?? '0') ?? 0) <= 0;
    final identityParts = <String>{
      if (product.brandName?.trim().isNotEmpty == true)
        product.brandName!.trim(),
      if (product.variantName?.trim().isNotEmpty == true)
        product.variantName!.trim(),
      if (product.sku?.trim().isNotEmpty == true) product.sku!.trim(),
    }.take(2).toList(growable: false);
    final identity = identityParts.isEmpty
        ? 'Standard item'
        : identityParts.join(' · ');
    final fallbackColors = switch (accentIndex % 3) {
      1 => const [Color(0xFFDCEEFF), Color(0xFF87BDEB)],
      2 => const [Color(0xFFE7EBF0), Color(0xFFAEBAC7)],
      _ => const [Color(0xFFCFE4F7), Color(0xFF6FA8DB)],
    };
    final initial = product.name.trim().isEmpty
        ? '•'
        : product.name.trim().characters.first.toUpperCase();

    return Semantics(
      button: true,
      enabled: !outOfStock,
      label:
          '${product.name}, $identity, KES ${(product.priceMinor / 100).toStringAsFixed(2)}',
      child: Opacity(
        opacity: outOfStock ? .48 : 1,
        child: Card(
          margin: EdgeInsets.zero,
          color: showImage ? Colors.white : const Color(0xFF145B99),
          clipBehavior: Clip.antiAlias,
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(18),
            side: const BorderSide(color: Color(0xFFD7E0E8)),
          ),
          child: InkWell(
            onTap: outOfStock ? null : onTap,
            child: !showImage
                ? Padding(
                    padding: const EdgeInsets.all(9),
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Flexible(
                          child: Text(
                            product.name,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              color: Colors.white,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                        ),
                        if (identityParts.isNotEmpty)
                          Text(
                            identity,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              color: Color(0xFFD5EAFE),
                              fontSize: 10,
                            ),
                          ),
                        Text(
                          orderMoney(product.priceMinor),
                          maxLines: 1,
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 12,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ],
                    ),
                  )
                : Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Expanded(
                        child: Stack(
                          fit: StackFit.expand,
                          children: [
                            if (product.imageUrl != null &&
                                product.imageUrl!.trim().isNotEmpty)
                              Image.network(
                                product.imageUrl!,
                                fit: BoxFit.cover,
                                alignment: Alignment.center,
                                filterQuality: FilterQuality.medium,
                                errorBuilder: (_, _, _) => _ProductFallback(
                                  initial: initial,
                                  colors: fallbackColors,
                                ),
                              )
                            else
                              _ProductFallback(
                                initial: initial,
                                colors: fallbackColors,
                              ),
                            Positioned(
                              right: 6,
                              bottom: 6,
                              child: Container(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 7,
                                  vertical: 4,
                                ),
                                decoration: BoxDecoration(
                                  color: const Color(0xE6173650),
                                  borderRadius: BorderRadius.circular(20),
                                  border: Border.all(color: Colors.white30),
                                ),
                                child: Text(
                                  'KES ${(product.priceMinor / 100).toStringAsFixed(2)}',
                                  style: const TextStyle(
                                    color: Colors.white,
                                    fontSize: 9,
                                    fontWeight: FontWeight.w900,
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.fromLTRB(8, 6, 8, 7),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              product.name,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                color: Color(0xFF173650),
                                fontSize: 12,
                                height: 1.05,
                                fontWeight: FontWeight.w900,
                              ),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              identity,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                color: Color(0xFF64748B),
                                fontSize: 9,
                                height: 1.05,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
          ),
        ),
      ),
    );
  }
}

class _ProductFallback extends StatelessWidget {
  const _ProductFallback({required this.initial, required this.colors});
  final String initial;
  final List<Color> colors;

  @override
  Widget build(BuildContext context) => DecoratedBox(
    decoration: BoxDecoration(
      gradient: LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: colors,
      ),
    ),
    child: Center(
      child: Text(
        initial,
        style: const TextStyle(
          color: Color(0xFF7A392C),
          fontSize: 28,
          fontWeight: FontWeight.w900,
        ),
      ),
    ),
  );
}

class ScannerScreen extends StatefulWidget {
  const ScannerScreen({super.key});
  @override
  State<ScannerScreen> createState() => _ScannerScreenState();
}

class _ScannerScreenState extends State<ScannerScreen> {
  bool handled = false;
  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: Colors.black,
    appBar: AppBar(
      backgroundColor: Colors.black,
      foregroundColor: Colors.white,
      title: const Text('Scan barcode'),
    ),
    body: Stack(
      fit: StackFit.expand,
      children: [
        MobileScanner(
          onDetect: (capture) {
            if (handled || capture.barcodes.isEmpty) return;
            final value = capture.barcodes.first.rawValue;
            if (value != null) {
              handled = true;
              Navigator.pop(context, value);
            }
          },
        ),
        Center(
          child: Container(
            width: 260,
            height: 160,
            decoration: BoxDecoration(
              border: Border.all(color: const Color(0xFF4C9DE3), width: 3),
              borderRadius: BorderRadius.circular(20),
            ),
          ),
        ),
        const Positioned(
          left: 20,
          right: 20,
          bottom: 40,
          child: Text(
            'Place the product barcode inside the frame',
            textAlign: TextAlign.center,
            style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700),
          ),
        ),
      ],
    ),
  );
}
