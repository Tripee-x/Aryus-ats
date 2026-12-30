import { useState } from 'react';
import axios from 'axios';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { GoogleLogin } from '@react-oauth/google';
import { ArrowRight, BriefcaseBusiness, Check, Eye, EyeOff, FileSearch, Sparkles } from 'lucide-react';
import { useToast } from '../hooks/useToast';
import { usePermissions } from '../hooks/usePermissions';
import Loader from '../components/Loader';
import ChangePasswordModal from '../components/ChangePasswordModal';
import DemoSignIn from '../components/demo/DemoSignIn';
import useDemoConfig, { useEmailSignInPath } from '../hooks/useDemoConfig';
import { API_BASE } from '../api/apiBase';
import { safeRedirect } from '../utils/safeRedirect';

const GOOGLE_CLIENT_ID=import.meta.env.VITE_GOOGLE_CLIENT_ID;

export default function LoginPage({ inModal = false, onSuccess } = {}){
  const [email,setEmail]=useState('');
  const [password,setPassword]=useState('');
  const [showPass,setShowPass]=useState(false);
  const [loading,setLoading]=useState(false);
  const [showChangePassword,setShowChangePassword]=useState(false);
  const navigate=useNavigate();
  const location=useLocation();
  const {toast}=useToast();
  const {refreshPermissions}=usePermissions();
  const {demoMode}=useDemoConfig();
  const emailSignInPath=useEmailSignInPath();

  const handlePasswordChanged=()=>{localStorage.clear();window.dispatchEvent(new Event('auth-change'));setShowChangePassword(false);toast('Password updated! Please log in again.','success',5000);navigate(emailSignInPath,{replace:true});};
  const completeLogin=async payload=>{
    localStorage.setItem('token',payload.token);
    localStorage.setItem('user',JSON.stringify(payload.user));
    window.dispatchEvent(new Event('auth-change'));
    try{await refreshPermissions();}catch{/* ignore */}
    if(payload.user.mustChangePassword){
      setShowChangePassword(true);
      return;
    }
    if(onSuccess){
      onSuccess(payload);
      return;
    }
    const redirectTo=safeRedirect(new URLSearchParams(location.search).get('redirect'));
    if(redirectTo){navigate(redirectTo,{replace:true});return;}
    navigate(location.state?.from||'/candidate/dashboard');
  };
  const signIn=async(loginEmail,loginPassword)=>{setLoading(true);try{const res=await axios.post(`${API_BASE}/auth/login`,{email:loginEmail,password:loginPassword});await completeLogin(res.data);}catch(err){toast(err.response?.data?.error||'Sign-in failed. Please check your connection and try again.','error');}finally{setLoading(false);}};
  const handleLogin=e=>{e.preventDefault();signIn(email,password);};
  const handleGoogleLogin=async response=>{const credential=response?.credential;if(!credential){toast('Google login failed','error');return;}setLoading(true);try{const res=await axios.post(`${API_BASE}/auth/google`,{credential});await completeLogin(res.data);}catch(err){toast(err.response?.data?.error||'Google login failed','error');}finally{setLoading(false);}};

  if (inModal && demoMode) {
    return <>
      <h2 style={{ fontSize: '26px', letterSpacing: '-1px', margin: '0 36px 6px 0' }}>Apply as a candidate</h2>
      <p style={{ fontSize: '13px', color: '#52645b', marginBottom: '18px' }}>No account or password needed in the demo.</p>
      <DemoSignIn only="candidate" onSuccess={onSuccess}/>
    </>;
  }

  if (inModal) {
    return (
      <div className="mk-login-modal-wrap" style={{ position: 'relative' }}>
        {showChangePassword && <ChangePasswordModal onPasswordChanged={handlePasswordChanged} />}
        {loading && <Loader text="Signing in…" />}
        <div className="mk-login-form-wrap" style={{ width: '100%', maxWidth: '100%', animation: 'none', margin: 0 }}>
          <span className="mk-eyebrow">Welcome back</span>
          <h2 style={{ fontSize: '26px', letterSpacing: '-1px', margin: '0 0 6px' }}>Sign in to Ats.</h2>
          <p style={{ fontSize: '13px', color: '#718078', marginBottom: '22px' }}>Continue to your candidate workspace.</p>
          <form onSubmit={handleLogin}>
            <label>Email address<input type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@email.com" required autoFocus/></label>
            <label><span>Password<button type="button" onClick={()=>navigate(`/forgotpassword${email?`?email=${encodeURIComponent(email)}`:''}`,{state:{email}})}>Forgot password?</button></span><div className="mk-password-field"><input type={showPass?'text':'password'} value={password} onChange={e=>setPassword(e.target.value)} aria-label="Password" placeholder="Enter your password" required/><button type="button" tabIndex={-1} onClick={()=>setShowPass(v=>!v)} aria-label={showPass?'Hide password':'Show password'}>{showPass?<EyeOff size={18}/>:<Eye size={18}/>}</button></div></label>
            <button className="mk-login-submit" type="submit" disabled={loading}>Sign in <ArrowRight size={17}/></button>
          </form>
          {GOOGLE_CLIENT_ID&&<><div className="mk-login-divider"><span>or continue with</span></div><div className="mk-google-login"><GoogleLogin onSuccess={handleGoogleLogin} onError={()=>toast('Google login failed','error')}/></div></>}
          <p className="mk-login-register" style={{ marginTop: '20px' }}>New to Ats? <Link to="/register">Create your account</Link></p>
        </div>
      </div>
    );
  }

  return <main className="mk-login-page">
    {showChangePassword&&<ChangePasswordModal onPasswordChanged={handlePasswordChanged}/>} {loading&&<Loader text="Signing in…"/>}
    <section className="mk-login-story">
      <span className="mk-eyebrow"><i/>Candidate workspace</span>
      <h1>Your next opportunity, <em>all in one place.</em></h1>
      <p>Apply, interview and follow every update through a calmer candidate experience.</p>
      <div className="mk-login-journey">
        <div><span><BriefcaseBusiness size={18}/></span><b>Discover roles</b><small>Find opportunities aligned with your experience.</small></div>
        <div><span><FileSearch size={18}/></span><b>Apply with context</b><small>Keep your profile, applications and progress together.</small></div>
        <div><span><Sparkles size={18}/></span><b>Interview confidently</b><small>Complete assessments and see what comes next.</small></div>
      </div>
      <div className="mk-login-proof"><Check size={15}/><span>One account for applications, interviews and offers.</span></div>
    </section>
    <section className="mk-login-panel">
      <div className="mk-login-portals"><Link to="/company-login">Company portal</Link><Link to="/staff-login">Staff portal</Link></div>
      <div className="mk-login-form-wrap">
        <span className="mk-eyebrow">Welcome back</span><h2>Sign in to Ats.</h2><p>Continue to your candidate workspace.</p>
        <form onSubmit={handleLogin}>
          <label>Email address<input type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@email.com" required/></label>
          <label><span>Password<button type="button" onClick={()=>navigate(`/forgotpassword${email?`?email=${encodeURIComponent(email)}`:''}`,{state:{email}})}>Forgot password?</button></span><div className="mk-password-field"><input type={showPass?'text':'password'} value={password} onChange={e=>setPassword(e.target.value)} aria-label="Password" placeholder="Enter your password" required/><button type="button" tabIndex={-1} onClick={()=>setShowPass(v=>!v)} aria-label={showPass?'Hide password':'Show password'}>{showPass?<EyeOff size={18}/>:<Eye size={18}/>}</button></div></label>
          <button className="mk-login-submit" type="submit" disabled={loading}>Sign in <ArrowRight size={17}/></button>
        </form>
        {GOOGLE_CLIENT_ID&&<><div className="mk-login-divider"><span>or continue with</span></div><div className="mk-google-login"><GoogleLogin onSuccess={handleGoogleLogin} onError={()=>toast('Google login failed','error')}/></div></>}
        <p className="mk-login-register">New to Ats? <Link to="/register">Create your account</Link></p>
      </div>
    </section>
  </main>;
}
