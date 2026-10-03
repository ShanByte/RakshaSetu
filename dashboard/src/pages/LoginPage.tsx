import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { Shield, KeyRound, Phone, AlertCircle, CheckCircle, Clock } from 'lucide-react';

export const LoginPage: React.FC = () => {
  const { login, requestOtp, isAuthenticated } = useAuth();
  const navigate = useNavigate();

  const [phoneDigits, setPhoneDigits] = useState('');
  const [otp, setOtp] = useState('');
  const [step, setStep] = useState<'PHONE' | 'OTP'>('PHONE');
  const [devOtp, setDevOtp] = useState<string | null>(null);

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  // Rate limiting & countdown timing
  const [retryCooldown, setRetryCooldown] = useState<number>(0);
  const [rateLimitPolicyInfo, setRateLimitPolicyInfo] = useState<string | null>(null);

  const cleanPhoneInput = (val: string): string => {
    let cleaned = val.replace(/[\s\-()]/g, '');
    if (cleaned.startsWith('+91')) {
      cleaned = cleaned.slice(3);
    } else if (cleaned.startsWith('91') && cleaned.length > 10) {
      cleaned = cleaned.slice(2);
    } else if (cleaned.startsWith('0')) {
      cleaned = cleaned.slice(1);
    }
    return cleaned.replace(/\D/g, '').slice(0, 10);
  };

  useEffect(() => {
    if (isAuthenticated) {
      navigate('/verification-queue', { replace: true });
    } else {
      setStep('PHONE');
      setPhoneDigits('');
      setOtp('');
      setDevOtp(null);
      setError(null);
    }
  }, [isAuthenticated, navigate]);

  // Countdown timer effect
  useEffect(() => {
    if (retryCooldown <= 0) return;
    const interval = setInterval(() => {
      setRetryCooldown((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [retryCooldown]);

  const handleRequestOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!/^[6-9]\d{9}$/.test(phoneDigits)) {
      setError('Please enter a valid 10-digit mobile number starting with 6, 7, 8, or 9.');
      return;
    }
    setError(null);
    setInfoMessage(null);
    setIsLoading(true);

    const fullPhone = `+91${phoneDigits}`;

    try {
      const res = await requestOtp(fullPhone);
      setInfoMessage(res.message);
      if (res.devOtp) {
        setDevOtp(res.devOtp);
      }
      setStep('OTP');

      // Use real header values if present
      if (res.retryAfterSeconds && res.retryAfterSeconds > 0) {
        setRetryCooldown(res.retryAfterSeconds);
      } else {
        // Standard minimum re-request cooldown (60 seconds)
        setRetryCooldown(60);
      }

      if (res.rateLimitPolicy) {
        setRateLimitPolicyInfo(`Policy: ${res.rateLimitPolicy}`);
      }
    } catch (err: any) {
      if (err.status === 429 || err.code === 'RATE_LIMITED') {
        setError('Too many attempts. Try again in a few minutes.');
      } else {
        setError(err.error || 'Failed to request OTP');
      }
      // If 429 RATE_LIMITED, read actual Retry-After from error
      if (err.retryAfterSeconds) {
        setRetryCooldown(err.retryAfterSeconds);
      }
      if (err.rateLimitPolicy) {
        setRateLimitPolicyInfo(`Policy: ${err.rateLimitPolicy}`);
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);

    const fullPhone = `+91${phoneDigits}`;

    try {
      const user = await login(fullPhone, otp);
      if (user.role !== 'ADMIN') {
        setError('Access Denied: Admin privileges required to access this dashboard.');
        return;
      }
      navigate('/verification-queue');
    } catch (err: any) {
      if (err.status === 429 || err.code === 'RATE_LIMITED') {
        setError('Too many attempts. Try again in a few minutes.');
      } else {
        setError(err.error || 'Authentication failed. Please verify your OTP.');
      }
      if (err.retryAfterSeconds) {
        setRetryCooldown(err.retryAfterSeconds);
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col justify-center py-12 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center">
        <div className="inline-flex p-3 rounded-2xl bg-blue-600/15 text-blue-400 border border-blue-500/30 mb-4 shadow-xl shadow-blue-950/50">
          <Shield className="w-10 h-10 text-blue-400" />
        </div>
        <h2 className="text-2xl font-black tracking-tight text-white uppercase">
          Raksha Setu
        </h2>
        <p className="mt-1 text-sm text-slate-400 font-medium">
          HQ Personnel & Operations Authentication Console
        </p>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-slate-900/90 py-8 px-6 shadow-2xl border border-slate-800 rounded-2xl sm:px-10">
          {error && (
            <div className="mb-6 p-4 rounded-xl bg-red-950/80 border border-red-800/80 text-red-300 text-sm flex items-start gap-3">
              <AlertCircle className="w-5 h-5 shrink-0 text-red-400 mt-0.5" />
              <div>
                <p className="font-semibold text-red-200">Authentication Error</p>
                <p className="text-xs text-red-300/90 mt-0.5">{error}</p>
                {rateLimitPolicyInfo && (
                  <p className="text-[11px] text-red-400 font-mono mt-1">{rateLimitPolicyInfo}</p>
                )}
              </div>
            </div>
          )}

          {infoMessage && (
            <div className="mb-6 p-4 rounded-xl bg-blue-950/80 border border-blue-800/80 text-blue-300 text-sm flex items-start gap-3">
              <CheckCircle className="w-5 h-5 shrink-0 text-blue-400 mt-0.5" />
              <div>
                <p className="font-semibold text-blue-200">Notice</p>
                <p className="text-xs text-blue-300/90 mt-0.5">{infoMessage}</p>
              </div>
            </div>
          )}

          {step === 'PHONE' ? (
            <form onSubmit={handleRequestOtp} className="space-y-6">
              <div>
                <label htmlFor="phone" className="block text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Officer Mobile Number
                </label>
                <div className="mt-2 relative flex rounded-lg shadow-sm">
                  <div className="inline-flex items-center gap-1.5 px-3 rounded-l-lg border border-r-0 border-slate-700 bg-slate-800 text-slate-400 select-none text-sm font-mono font-semibold">
                    <Phone className="w-4 h-4 text-slate-500" />
                    <span>+91</span>
                  </div>
                  <input
                    id="phone"
                    name="phone"
                    type="tel"
                    inputMode="numeric"
                    autoComplete="off"
                    required
                    maxLength={10}
                    value={phoneDigits}
                    onChange={(e) => setPhoneDigits(cleanPhoneInput(e.target.value))}
                    placeholder="9876543210"
                    pattern="^[6-9]\d{9}$"
                    title="10-digit mobile number starting with 6, 7, 8, or 9"
                    className="block w-full px-3 py-2.5 bg-slate-800/80 border border-slate-700 rounded-r-lg text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm font-mono tracking-wider"
                  />
                </div>
                <p className="mt-1.5 text-xs text-slate-400">
                  Enter your registered mobile number
                </p>
              </div>

              <button
                type="submit"
                disabled={isLoading || retryCooldown > 0}
                className="w-full flex justify-center items-center gap-2 py-2.5 px-4 border border-transparent rounded-lg shadow-lg text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 transition-colors"
              >
                {isLoading ? (
                  <span className="w-4 h-4 border-2 border-white/20 border-t-white rounded-full animate-spin"></span>
                ) : retryCooldown > 0 ? (
                  <>
                    <Clock className="w-4 h-4" />
                    <span>Wait {retryCooldown}s to retry</span>
                  </>
                ) : (
                  <>
                    <KeyRound className="w-4 h-4" />
                    <span>Request Secure OTP</span>
                  </>
                )}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLogin} className="space-y-6">
              {import.meta.env.DEV && Boolean(devOtp) && (
                <div className="p-3.5 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-300 text-xs font-mono flex items-center justify-between shadow-lg shadow-amber-950/20">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping"></span>
                    <span className="font-bold text-amber-200 uppercase tracking-wide">DEV MODE</span>
                    <span className="text-slate-500">|</span>
                    <span>OTP: <strong className="text-amber-100 tracking-widest text-sm font-bold">{devOtp}</strong></span>
                  </div>
                  <span className="text-[10px] text-amber-400/80 uppercase tracking-wider font-sans border border-amber-500/30 px-1.5 py-0.5 rounded bg-amber-500/10">
                    Console Delivery
                  </span>
                </div>
              )}
              <div>
                <div className="flex items-center justify-between">
                  <label htmlFor="otp" className="block text-xs font-semibold uppercase tracking-wider text-slate-300">
                    6-Digit One-Time Password
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setStep('PHONE');
                      setOtp('');
                      setDevOtp(null);
                      setError(null);
                    }}
                    className="text-xs text-blue-400 hover:text-blue-300 font-medium"
                  >
                    Change Number
                  </button>
                </div>
                <div className="mt-2 relative rounded-lg shadow-sm">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-500">
                    <KeyRound className="w-5 h-5" />
                  </div>
                  <input
                    id="otp"
                    name="otp"
                    type="text"
                    required
                    maxLength={6}
                    autoFocus
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                    placeholder="123456"
                    className="block w-full pl-10 pr-3 py-2.5 bg-slate-800/80 border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 tracking-widest text-center text-lg font-mono focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  />
                </div>
                <div className="mt-2 flex items-center justify-between text-xs text-slate-400">
                  <span>Target: <strong className="font-mono text-slate-300">{`+91XXXXXX${phoneDigits.slice(-4)}`}</strong></span>
                  {retryCooldown > 0 ? (
                    <span className="text-amber-400 flex items-center gap-1 font-mono">
                      <Clock className="w-3.5 h-3.5" />
                      Resend in {retryCooldown}s
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleRequestOtp()}
                      className="text-blue-400 hover:text-blue-300 font-semibold"
                    >
                      Resend OTP
                    </button>
                  )}
                </div>
              </div>

              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setStep('PHONE');
                    setOtp('');
                    setDevOtp(null);
                    setError(null);
                  }}
                  className="w-1/3 py-2.5 px-3 border border-slate-700 rounded-lg text-sm font-medium text-slate-300 bg-slate-800 hover:bg-slate-700 transition-colors"
                >
                  Back
                </button>
                <button
                  type="submit"
                  disabled={isLoading || otp.length !== 6}
                  className="w-2/3 flex justify-center items-center gap-2 py-2.5 px-4 border border-transparent rounded-lg shadow-lg text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 transition-colors"
                >
                  {isLoading ? (
                    <span className="w-4 h-4 border-2 border-white/20 border-t-white rounded-full animate-spin"></span>
                  ) : (
                    'Verify & Sign In'
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
