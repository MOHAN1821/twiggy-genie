import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { Camera, CheckCircle2, ShieldAlert, XCircle } from 'lucide-react';
import { ErrorBox, Spinner } from '../components/ui';
import { api, inr } from '../lib/api';
import { useToast } from '../lib/toast';

const LABEL: Record<string, string> = { phonepe: 'PhonePe', gpay: 'Google Pay', paytm: 'Paytm', upi_qr: 'UPI QR', cod: 'Cash on Delivery' };

/**
 * DEMO payment screen. Shows the real order amount and a QR whose payload is a Twiggy demo token (not a UPI
 * link, so no real app can pay it). Payment status only changes on the server. Never asks for a UPI PIN.
 */
export default function PayPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { toast, toastError } = useToast();
  const [order, setOrder] = useState<any>(null);
  const [session, setSession] = useState<any>(null);
  const [qr, setQr] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [cam, setCam] = useState<{ on: boolean; msg?: string }>({ on: false });
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const start = async () => {
    setErr(null);
    try {
      const s = (await api(`/api/orders/${id}/payment/start`, { body: {} })).payment;
      setSession(s);
      setQr(await QRCode.toDataURL(s.qrPayload, { margin: 1, width: 240 }));
    } catch (e) {
      setErr(e);
    }
  };
  useEffect(() => {
    (async () => {
      try {
        const o = (await api(`/api/orders/${id}`)).order;
        setOrder(o);
        if (o.payment?.status === 'paid' || o.payment?.method === 'cod') return nav(`/orders/${id}/confirmed`, { replace: true });
        if (o.status === 'CANCELLED') return;
        await start();
      } catch (e) {
        setErr(e);
      }
    })();
    return () => stopCamera();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCam((c) => ({ ...c, on: false }));
  };

  const complete = async (outcome: 'success' | 'failure', qrPayload?: string) => {
    if (busy) return;
    setBusy(outcome);
    setErr(null);
    try {
      const r = await api(`/api/orders/${id}/payment/demo-complete`, { body: qrPayload ? { qrPayload, outcome } : { sessionId: session.sessionId, outcome } });
      setOrder(r.order);
      if (outcome === 'success') {
        toast('success', `Payment successful (demo) · ref ${r.order.payment.reference}`);
        stopCamera();
        nav(`/orders/${id}/confirmed`, { replace: true });
      } else {
        toast('error', 'Payment failed (demo). Retry or choose Cash on Delivery.');
        setSession(null);
        setQr('');
      }
    } catch (e) {
      setErr(e);
      toastError(e);
    } finally {
      setBusy(null);
    }
  };

  const scan = async () => {
    const BD = (window as any).BarcodeDetector;
    if (!BD || !navigator.mediaDevices?.getUserMedia) return setCam({ on: false, msg: "This browser can't scan QR codes with the camera. Use the demo button below." });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      streamRef.current = stream;
      setCam({ on: true, msg: 'Point the camera at the Twiggy demo QR code.' });
      requestAnimationFrame(async () => {
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
        const det = new BD({ formats: ['qr_code'] });
        const tick = async () => {
          if (!streamRef.current || !videoRef.current) return;
          try {
            const codes = await det.detect(videoRef.current);
            const v = codes?.[0]?.rawValue as string | undefined;
            if (v) {
              if (!v.startsWith('TWIGGY-DEMO-PAYMENT:')) setCam({ on: true, msg: 'That is not a Twiggy demo payment code.' });
              else return void complete('success', v);
            }
          } catch {
            /* keep scanning */
          }
          setTimeout(tick, 400);
        };
        void tick();
      });
    } catch (e: any) {
      setCam({ on: false, msg: e?.name === 'NotAllowedError' ? 'Camera permission was denied. Use the demo button below instead.' : "Couldn't open the camera. Use the demo button below instead." });
    }
  };

  const cod = async () => {
    setBusy('cod');
    try {
      await api(`/api/orders/${id}/payment/cod`, { method: 'POST' });
      toast('success', 'Switched to Cash on Delivery');
      nav(`/orders/${id}/confirmed`, { replace: true });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };

  if (!order) return <div className="p-8">{err ? <ErrorBox error={err} /> : <Spinner className="h-6 w-6 text-brand-500" />}</div>;
  if (order.status === 'CANCELLED')
    return (
      <div className="mx-auto max-w-md p-8 text-center">
        <XCircle className="mx-auto h-10 w-10 text-stone-400" />
        <h1 className="mt-2 text-xl font-extrabold">This order was cancelled</h1>
        <p className="text-sm text-stone-500">{order.cancelledReason}</p>
        <Link to="/discover" className="btn-primary mt-4">Browse restaurants</Link>
      </div>
    );
  return (
    <div className="mx-auto max-w-md p-4 md:p-8" data-testid="pay-page">
      <div className="mb-4 rounded-xl border-2 border-dashed border-amber-400 bg-amber-50 px-4 py-2 text-center text-sm font-extrabold tracking-wide text-amber-900">DEMO PAYMENT — simulated, no real money is transferred</div>
      <div className="card p-5 text-center">
        <div className="text-sm text-stone-500">Pay {order.restaurant.name} via {LABEL[session?.method ?? order.payment?.method] ?? 'UPI'}</div>
        <div className="mt-1 text-3xl font-black" data-testid="pay-amount">{inr(order.pricing.total)}</div>
        <div className="text-xs text-stone-400">Order {order.orderId}</div>
        <div className="mt-2 text-sm">Status: <b data-testid="pay-status">{order.payment?.status === 'failed' ? 'Payment failed' : order.payment?.status === 'paid' ? 'Paid' : 'Waiting for payment'}</b></div>
        <ErrorBox error={err} />
        {session && qr ? (
          <>
            <img src={qr} alt="Demo payment QR code" className="mx-auto mt-4 h-56 w-56 rounded-lg border border-stone-200" data-testid="pay-qr" />
            <p className="mt-1 text-xs text-stone-400">Demo QR — it is not a UPI code and can't be paid by a real UPI app.</p>
          </>
        ) : (
          <button className="btn-primary mt-4" onClick={() => void start()}>{order.payment?.status === 'failed' ? 'Retry payment' : 'Start payment'}</button>
        )}
        {cam.on && <video ref={videoRef} className="mx-auto mt-3 aspect-square w-56 rounded-lg bg-black object-cover" muted playsInline />}
        {cam.msg && <p className="mt-2 text-xs text-stone-600" role="status">{cam.msg}</p>}
        {session && (
          <div className="mt-4 grid gap-2">
            {!cam.on ? <button className="btn-ghost" onClick={() => void scan()}><Camera className="h-4 w-4" /> Scan QR with camera</button> : <button className="btn-ghost" onClick={stopCamera}>Stop camera</button>}
            <button className="btn-primary py-3" disabled={!!busy} onClick={() => void complete('success')}>{busy === 'success' ? <Spinner /> : <><CheckCircle2 className="h-4 w-4" /> Simulate successful payment</>}</button>
            <button className="btn-ghost text-red-600" disabled={!!busy} onClick={() => void complete('failure')}>{busy === 'failure' ? <Spinner /> : 'Simulate payment failure'}</button>
          </div>
        )}
        <div className="mt-4 border-t border-stone-100 pt-3 text-sm">
          <button className="font-semibold text-brand-700" disabled={!!busy} onClick={() => void cod()}>Pay with Cash on Delivery instead</button>
        </div>
        <p className="mt-3 flex items-start gap-1.5 text-left text-xs text-stone-500"><ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Twiggy never asks for your UPI PIN, OTP or bank password. The kitchen starts only after the payment is confirmed by our server; unpaid orders are cancelled after {session?.expiresInMinutes ?? 15} minutes.</p>
      </div>
    </div>
  );
}
