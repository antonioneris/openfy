Pod::Spec.new do |s|
  s.name = 'OpenFyCore'
  s.version = '1.0.0'
  s.summary = 'Search, downloads and player of the OpenFy iPhone app'
  s.homepage = 'https://github.com/antonioneris/openfy'
  s.license = 'MIT'
  s.author = 'OpenFy'
  s.source = { :path => '.' }
  s.ios.deployment_target = '15.0'
  s.swift_version = '5.9'
  s.source_files = 'Sources/**/*.swift', 'Plugin/**/*.swift'
  s.dependency 'Capacitor'
end
