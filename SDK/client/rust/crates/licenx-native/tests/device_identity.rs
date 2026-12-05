use licenx_native::device;
#[test]fn deterministic_app_scoped_id_no_generic_fallback(){
    let raw="12345678-1234-abcd-1234-123456789abc";
    let a=device::from_machine_id("fixture",raw).unwrap();
    assert_eq!(a,device::from_machine_id("fixture",&raw.to_uppercase()).unwrap());
    assert_ne!(a,device::from_machine_id("other",raw).unwrap());
    for invalid in ["","00000000000000000000000000000000","GENERIC-SYSTEM-UUID"]{assert!(device::from_machine_id("fixture",invalid).is_err());}
    assert_eq!(device::explicit_identity("HWID-1234-5678-ABCD-EF12").unwrap(),"HWID-1234-5678-ABCD-EF12");
    assert!(device::explicit_identity(" ").is_err());
    assert_ne!(device::random_nonce().unwrap(),device::random_nonce().unwrap());
}
#[tokio::test]async fn hosted_native_probe_is_stable(){
    let a=device::discover("fixture").await.unwrap();let b=device::discover("fixture").await.unwrap();
    assert_eq!(a,b);assert!(a.starts_with("HWID-RUST-"));
}
