import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:razorpay_flutter/razorpay_flutter.dart';

import '../../core/api_client.dart';
import '../../data/models.dart';
import '../../data/repositories.dart';

/// What the payment sheet hands back. It is only RELAYED to the server, which verifies the signature and reads the
/// payment from the gateway; nothing in the app decides that a booking is paid.
class CheckoutResult {
  const CheckoutResult(
      {required this.orderId,
      required this.paymentId,
      required this.signature});
  final String orderId, paymentId, signature;
}

class CheckoutCancelled implements Exception {}

class CheckoutFailed implements Exception {}

/// Raised when this device or deployment cannot take a payment (no Razorpay on this platform, or the server is on a test gateway in a release build).
class CheckoutUnavailable implements Exception {
  CheckoutUnavailable(this.reason);
  final String
      reason; // a catalog key, so it can be shown in the person's language
}

abstract class CheckoutLauncher {
  Future<CheckoutResult> open(PaymentOrder order,
      {required String merchantName});
}

class RazorpayCheckout implements CheckoutLauncher {
  @override
  Future<CheckoutResult> open(PaymentOrder order,
      {required String merchantName}) {
    final done = Completer<CheckoutResult>();
    final rz = Razorpay();
    void finish(void Function() f) {
      if (!done.isCompleted) f();
      rz.clear();
    }

    rz.on(
        Razorpay.EVENT_PAYMENT_SUCCESS,
        (PaymentSuccessResponse r) => finish(() {
              if (r.orderId == null ||
                  r.paymentId == null ||
                  r.signature == null) {
                done.completeError(CheckoutFailed());
              } else {
                done.complete(CheckoutResult(
                    orderId: r.orderId!,
                    paymentId: r.paymentId!,
                    signature: r.signature!));
              }
            }));
    rz.on(
        Razorpay.EVENT_PAYMENT_ERROR,
        (PaymentFailureResponse r) => finish(() => done.completeError(
            r.code == Razorpay.PAYMENT_CANCELLED
                ? CheckoutCancelled()
                : CheckoutFailed())));
    rz.on(
        Razorpay.EVENT_EXTERNAL_WALLET,
        (ExternalWalletResponse
            r) {}); // the wallet app reports back through the success/error events
    rz.open({
      'key': order.keyId,
      'order_id': order.orderId,
      'amount': order.amountPaise,
      'currency': order.currency,
      'name': merchantName
    });
    return done.future;
  }
}

/// Used where Razorpay's native SDK does not exist (web, desktop).
class UnsupportedCheckout implements CheckoutLauncher {
  @override
  Future<CheckoutResult> open(PaymentOrder order,
          {required String merchantName}) =>
      Future.error(CheckoutUnavailable('mobile.paymentUnsupported'));
}

final checkoutProvider = Provider<CheckoutLauncher>((ref) {
  final mobile = !kIsWeb &&
      (defaultTargetPlatform == TargetPlatform.android ||
          defaultTargetPlatform == TargetPlatform.iOS);
  return mobile ? RazorpayCheckout() : UnsupportedCheckout();
});

enum PayOutcome { confirmed, pending, failed }

/// The whole "pay now" step: ask the server for the order (priced by the server), open checkout, relay the result for
/// verification. [allowTestGateway] lets a debug build use the development gateway; a release build never does.
Future<PayOutcome> runPayment({
  required PaymentRepository payments,
  required CheckoutLauncher launcher,
  required String appointmentId,
  String merchantName = 'DoctorConnect',
  bool allowTestGateway = kDebugMode,
}) async {
  final order = await payments.createOrder(appointmentId);
  final CheckoutResult result;
  if (order.provider == 'MOCK') {
    if (!allowTestGateway)
      throw CheckoutUnavailable('mobile.paymentNotConfigured');
    final s = await payments.simulate(order.orderId);
    result = CheckoutResult(
        orderId: s['orderId']!,
        paymentId: s['paymentId']!,
        signature: s['signature']!);
  } else {
    result = await launcher.open(order, merchantName: merchantName);
  }
  final v = await payments.verify(
      orderId: result.orderId,
      paymentId: result.paymentId,
      signature: result.signature);
  switch (v.result) {
    case 'APPLIED':
      return PayOutcome.confirmed;
    case 'FAILED':
      return PayOutcome.failed;
    default:
      return PayOutcome
          .pending; // paid but the gateway has not confirmed yet; the server settles it, the screen keeps checking
  }
}

/// Maps any error from the payment step to a catalog key.
String paymentErrorKey(Object e) {
  if (e is CheckoutCancelled) return 'pay.dismissed';
  if (e is CheckoutFailed) return 'pay.failed';
  if (e is CheckoutUnavailable) return e.reason;
  if (e is ApiException) return apiErrorKey(e);
  return 'err.generic';
}

/// Known API failure codes to catalog keys; anything else is a generic message (server faults never show internals).
String apiErrorKey(ApiException e) {
  const byCode = {
    'SLOT_UNAVAILABLE': 'err.slotUnavailable',
    'SLOT_NOT_OFFERED': 'err.slotNotOffered',
    'TOO_MANY_HOLDS': 'err.tooManyHolds',
    'TOO_MANY_REQUESTS': 'err.tooManyRequests',
    'ALREADY_BOOKED_AT_THAT_TIME': 'err.alreadyBooked',
    'HOLD_EXPIRED': 'err.holdExpired',
    'NOT_PAYABLE': 'err.notPayable',
    'PAYMENT_GATEWAY_UNAVAILABLE': 'err.gatewayDown',
    'INVALID_SIGNATURE': 'err.paymentVerify',
    'PAYMENT_MISMATCH': 'err.paymentVerify',
    'RATE_LIMITED': 'err.rateLimited',
    'NETWORK': 'err.network',
    'TOO_LATE': 'err.tooLate',
    'TOO_LATE_TO_RESCHEDULE': 'err.tooLateToReschedule',
    'RESCHEDULE_LIMIT': 'err.rescheduleLimit',
    'STATE_CHANGED': 'err.stateChanged',
    'HAS_UPCOMING_APPOINTMENTS': 'err.hasUpcoming',
    'TOO_MANY_DEPENDENTS': 'err.tooManyDependents',
    'MODE_NOT_OFFERED': 'err.slotNotOffered',
  };
  final k = byCode[e.code];
  if (k != null) return k;
  return e.status >= 500 ? 'err.server' : 'err.generic';
}
